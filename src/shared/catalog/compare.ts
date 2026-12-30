import { tr } from '../i18n'
import type { Catalog, Column, Engine, Table } from '../model'
import { alterSql, newColumn } from './design'
import { copyColumns, copySql } from '../data/copy'
import { type SqlScope, isBinary, scopeOf } from '../sql/statements'
import { relations } from '../sql/joins'

export type Difference = {
  table: string
  object: string
  source: string
  target: string
  status: 'missing' | 'extra' | 'different'
  sql?: string
}
export const labels = {
  get missing() {
    return tr('目标缺少')
  },
  get extra() {
    return tr('目标独有')
  },
  get different() {
    return tr('定义不同')
  },
}

function summary(t: Table) {
  return (t.kind === 'view' ? tr('视图') : tr('表')) + ' · ' + t.columns.length + tr(' 列')
}
function description(c: Column) {
  return [
    c.type,
    c.pk ? tr('主键') : '',
    c.nullable ? tr('可空') : tr('非空'),
    c.auto ? tr('自动编号') : '',
    c.generated ? tr('生成列') : '',
    c.default === null ? '' : tr('默认 ') + c.default,
  ]
    .filter(Boolean)
    .join(' · ')
}
function newTable(e: Engine, t: Table, source?: Engine, schema?: SqlScope) {
  if (t.kind !== 'table' || t.columns.some((c) => isBinary(c.type))) return
  try {
    return copySql(e, t.name, copyColumns(e, t.columns, source), schema)
  } catch {
    return
  }
}
function newField(e: Engine, name: string, c: Column, source?: Engine, schema?: SqlScope) {
  if (c.pk || c.auto || c.generated || isBinary(c.type)) return
  const def = copyColumns(e, [c], source)[0]
  try {
    // Adding columns with NOT NULL or untrusted default expressions to
    // existing tables is deliberately left to the operator.
    copySql(e, name, [def], schema)
    return alterSql(e, name, 'add', { ...newColumn(e), name: c.name, type: def.type }, [], '', false, schema)
  } catch {
    return
  }
}
export function differences(left: Catalog, right: Catalog, e: Engine, source?: Engine) {
  const a = new Map(left.tables.map((t) => [t.name, t]))
  const b = new Map(right.tables.map((t) => [t.name, t]))
  const list: Difference[] = []
  function add(table: string, object: string, source = '', target = '', sql?: string) {
    if (source === target) return
    list.push({
      table,
      object,
      source,
      target,
      status: !target ? 'missing' : !source ? 'extra' : 'different',
      sql,
    })
  }
  for (const [name, t] of a) {
    const other = b.get(name)
    if (!other || t.kind !== other.kind) {
      add(
        name,
        name,
        summary(t),
        other ? summary(other) : '',
        !other ? newTable(e, t, source, scopeOf(right)) : undefined,
      )
      continue
    }
    const cols = new Map(other.columns.map((c) => [c.name, c]))
    for (const c of t.columns) {
      const found = cols.get(c.name)
      add(
        name,
        tr('列 · ') + c.name,
        description(c),
        found ? description(found) : '',
        !found && other.kind === 'table' ? newField(e, name, c, source, scopeOf(right)) : undefined,
      )
      cols.delete(c.name)
    }
    for (const c of cols.values()) add(name, tr('列 · ') + c.name, '', description(c))
    const keys = (o: Table) =>
      o.indexes
        .map(
          (idx) =>
            (idx.primary ? tr('主键') : idx.unique ? tr('唯一') : tr('普通')) +
            ' (' +
            idx.columns.join(', ') +
            ')',
        )
        .sort()
        .join('，')
    add(name, tr('索引列'), keys(t), keys(other))
  }
  for (const [name, t] of b) if (!a.has(name)) add(name, name, '', summary(t))
  function refs(c: Catalog) {
    const map = new Map<string, string[]>()
    for (const link of relations(c.tables)) {
      const group = map.get(link.from) ?? []
      group.push(
        link.pairs.map((p) => p.column).join(', ') +
          ' → ' +
          link.to +
          ' (' +
          link.pairs.map((p) => p.target).join(', ') +
          ')',
      )
      map.set(link.from, group)
    }
    return map
  }
  const r1 = refs(left),
    r2 = refs(right)
  for (const name of new Set([...r1.keys(), ...r2.keys()])) {
    if (a.has(name) && b.has(name))
      add(name, tr('外键'), r1.get(name)?.sort().join('，'), r2.get(name)?.sort().join('，'))
  }
  return list.sort((x, y) => x.table.localeCompare(y.table))
}
