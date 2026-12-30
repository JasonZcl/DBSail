import type { Cell, Change, Table, Column, Field, Engine, RowKey } from '../../../shared/model'
import { changeSql, isBinary } from '../../../shared/sql/statements'
import { tr } from '../../../shared/i18n'
import type { Edits, History } from './gridEdits'

export type Decision = 'mine' | 'theirs'
export type Choices = ReadonlyMap<string, Decision>

export function originalKey(table: Table, change: Change): RowKey {
  const key: RowKey = []
  if (!change.original || change.original.length !== table.columns.length || change.action === 'insert')
    return key
  for (const [i, c] of table.columns.entries()) {
    if (!c.pk) continue
    const v = change.original[i]
    if (v === null || isBinary(c.type)) return []
    key.push([c.name, v])
  }
  return key
}

export function reviewItems(engine: Engine, table: Table, edits: Edits, offset: number) {
  const keys = table.columns.flatMap((c, j) => (c.pk ? [j] : []))
  // Preserve the exact order sent to apply, including negative draft row ids.
  return Object.entries(edits).map(([key, change], order) => {
    const id = Number(key)
    const label = keys
      .flatMap((i) => {
        const name = table.columns[i].name
        const value = change.original
          ? change.original[i]
          : Object.hasOwn(change.values, name)
            ? change.values[name]
            : undefined
        return value === undefined
          ? []
          : [name + ' = ' + (value === null ? 'NULL' : value === '' ? "''" : String(value))]
      })
      .join(' · ')
    let invalid = ''
    try {
      changeSql(engine, table, change, true)
    } catch (error) {
      invalid = error instanceof Error ? error.message : String(error)
    }
    return {
      id,
      order,
      change,
      invalid,
      label: label || (id < 0 ? tr('新记录 {0}', -id) : tr('第 {0} 行', offset + id + 1)),
    }
  })
}

export type ReviewItem = ReturnType<typeof reviewItems>[number]
export function matchesReview(item: ReviewItem, needle: string) {
  if (!needle) return true
  const includes = (s: string) => s.toLocaleLowerCase().includes(needle)
  return (
    includes(item.label) ||
    Object.entries(item.change.values).some(([k, v]) => includes(k) || includes(String(v))) ||
    !!item.change.original?.some((v) => includes(String(v)))
  )
}

export function canDropField(change: Change, column: Column) {
  return (
    Object.hasOwn(change.values, column.name) &&
    (change.action === 'update' ||
      (change.action === 'insert' && (column.nullable || column.default !== null || column.auto)))
  )
}

// Only the original page describes the staged row positions after schema drift.
// Explicitly select the exported fields. Never serialize connection or query state.
export function pendingSnapshot(table: string, fields: readonly Field[], edits: Edits) {
  return JSON.stringify(
    {
      format: 'DBSail.pending.v1',
      table,
      fields: fields.map(({ name, type }) => ({ name, type })),
      changes: Object.values(edits).map(({ action, original, values }) => ({
        action,
        original,
        values: Object.entries(values).map(([column, value]) => ({ column, value })),
      })),
    },
    null,
    2,
  )
}

export function dropField(change: Change, name: string): Change | undefined {
  if (!Object.hasOwn(change.values, name)) return change
  const values = { ...change.values }
  delete values[name]
  // A default-only INSERT is still a real operation. Removing it requires
  // the separate, explicit "revert row" action.
  if (!Object.keys(values).length && change.action === 'update') return
  return { ...change, values }
}

// Absence, SQL NULL and the empty string have different database meanings.
// Use the original row for untouched fields, never a formatted display string.
export function compareRow(table: Table, change: Change, live?: Cell[]) {
  const original = change.original
  if (
    live &&
    (!original ||
      live.length !== table.columns.length ||
      original.length !== live.length ||
      !originalKey(table, change).length ||
      table.columns.some((c, i) => c.pk && live[i] !== original[i]))
  )
    throw Error(tr('返回的主键与原值不同，无法合并。'))
  return table.columns.map((column, i) => {
    const name = column.name
    const staged = Object.hasOwn(change.values, name)
    const before = original?.[i]
    const current = live?.[i]
    const after = staged ? change.values[name] : undefined
    const external = !!live && before !== current
    const conflict = external && staged && current !== after
    return { name, column, staged, before, current, after, external, conflict }
  })
}

// Build a new optimistic update. The next apply still compares the entire
// new snapshot in SQL, even if a different writer wins the race again.
export function reconcile(table: Table, change: Change, live: Cell[], choices: Choices): Change | undefined {
  if (change.action !== 'update') throw Error(tr('只能合并修改中的记录。'))
  const fields = compareRow(table, change, live)
  const values: [string, Cell][] = []
  for (const field of fields) {
    if (!field.staged || field.current === field.after) continue
    if (field.conflict) {
      const choice = choices.get(field.name)
      if (!choice) throw Error(tr('请先逐列选择要保留的值。'))
      if (choice === 'theirs') continue
    }
    values.push([field.name, field.after!])
  }
  if (values.length) return { action: 'update', original: live, values: Object.fromEntries(values) }
}

// Once a row's baseline changes, older undo frames must never restore its
// obsolete original values. Preserve the independent edits on all other rows.
export function replaceBaseline(history: History, index: number, change?: Change): History {
  const frames: Edits[] = []
  for (const frame of [...(history.undo ?? []), history.edits]) {
    const clean = { ...frame }
    delete clean[index]
    const prev = frames.at(-1)
    if (
      !prev ||
      Object.keys(clean).length !== Object.keys(prev).length ||
      Object.keys(clean).some((k) => prev[Number(k)] !== clean[Number(k)])
    )
      frames.push(clean)
  }
  return {
    edits: change ? { ...frames.at(-1), [index]: change } : frames.pop()!,
    undo: frames.slice(-60),
    redo: [],
  }
}
