import { tr } from '../../shared/i18n'
import { DatabaseSync } from 'node:sqlite'
import type { Cell, MatchSummary, Table, RowDelta } from '../../shared/model'
import { matchPlan } from '../../shared/data/match'
import { rowCost } from '../drivers/base'
import type { PullRows } from '../bridge'

export async function compareTables(left: Table, right: Table, pull: PullRows) {
  const plan = matchPlan(left, right)
  const result: MatchSummary = {
    keys: plan.keys,
    fields: plan.fields,
    insertIssue: plan.insertIssue,
    count: { source: 0, target: 0, same: 0, insert: 0, update: 0, onlyTarget: 0 },
    changes: [],
    limited: false,
  }
  const { count } = result
  const shown = { insert: 0, update: 0, onlyTarget: 0 }
  const budget = { insert: 0, update: 0, onlyTarget: 0 }
  const add = (entry: RowDelta) => {
    const k = entry.action
    count[k]++
    if (shown[k] >= 2000 || budget[k] >= 4_000_000) {
      result.limited = true
      return
    }
    const size = Buffer.byteLength(JSON.stringify(entry))
    if (size + budget[k] > 4_000_000) {
      result.limited = true
      return
    }
    budget[k] += size
    shown[k]++
    result.changes.push(entry)
  }
  // The empty filename creates a private temporary database which SQLite
  // removes on close. Index size is independent of the renderer's heap.
  const db = new DatabaseSync('', { allowExtension: false })
  try {
    db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA temp_store=FILE; PRAGMA journal_mode=OFF; PRAGMA cache_size=-8192; CREATE TABLE lookup(pk TEXT PRIMARY KEY,src TEXT) WITHOUT ROWID; BEGIN',
    )
    const find = db.prepare('SELECT src FROM lookup WHERE pk=?')
    const insert = db.prepare('INSERT INTO lookup(pk,src) VALUES(?,?)')
    const used = db.prepare('UPDATE lookup SET src=NULL WHERE pk=?')
    for (const side of ['source', 'target'] as const) {
      let bytes = 0
      while (true) {
        const rows = await pull(count.source + count.target)
        if (!rows.length) break
        for (const row of rows) {
          bytes += rowCost(row)
          if (++count[side] > 1000000 || bytes > 512 * 1024 * 1024)
            throw new Error(tr('单表比对超过 100 万行或 512 MiB 估算容量上限。'))
          if (side === 'source') {
            const k = plan.key(row)
            if (find.get(k)) throw new Error(tr('来源主键重复，请核对主键和数据类型。'))
            insert.run(k, JSON.stringify(row))
          } else {
            const compact = plan.project(row)
            const k = plan.key(compact)
            const match = find.get(k)
            if (match) {
              if (match.src === null) throw new Error(tr('目标主键重复，请核对主键和数据类型。'))
              const source = JSON.parse(String(match.src)) as Cell[]
              used.run(k)
              const values = plan.changes(source, compact)
              if (!Object.keys(values).length) count.same++
              else add({ action: 'update', keys: plan.primary(source), values, original: plan.original(row) })
            } else {
              insert.run(k, null)
              add({
                action: 'onlyTarget',
                keys: plan.primary(compact),
                values: {},
                original: plan.original(row),
              })
            }
          }
        }
      }
    }
    let countMissing = 0
    for (const { src } of db.prepare('SELECT src FROM lookup WHERE src IS NOT NULL').iterate()) {
      const source = JSON.parse(String(src)) as Cell[]
      add({ action: 'insert', keys: plan.primary(source), values: plan.insert(source) })
      if (++countMissing % 2000 === 0) await pull(count.source + count.target)
    }
    return result
  } finally {
    db.close()
  }
}
