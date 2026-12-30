import { tr } from '../../../shared/i18n'
import type { Cell, Change, Column } from '../../../shared/model'
import { isBinary } from '../../../shared/sql/statements'
export type Edits = Record<number, Change>
export type History = { edits: Edits; undo?: Edits[]; redo?: Edits[] }
const limit = 60
export function nextEdits(current: History, edits: Edits): History | undefined {
  const keys = Object.keys(edits).map(Number)
  if (keys.length > 1000) throw new Error(tr('一次最多暂存 1,000 项变更，请先提交部分记录。'))
  if (keys.length === Object.keys(current.edits).length && keys.every((k) => current.edits[k] === edits[k]))
    return
  return { edits, undo: [...(current.undo ?? []).slice(1 - limit), current.edits], redo: [] }
}
export function stepEdits(current: History, dir: 'undo' | 'redo'): History | undefined {
  const from = current[dir] ?? []
  const to = dir === 'undo' ? 'redo' : 'undo'
  if (!from.length) return
  return { edits: from.at(-1)!, [dir]: from.slice(0, -1), [to]: [...(current[to] ?? []), current.edits] }
}
export function rowRange(order: number[], start: number | undefined, end: number) {
  const i = start === undefined ? -1 : order.indexOf(start),
    j = order.indexOf(end)
  return i < 0 || j < 0 ? [end] : order.slice(Math.min(i, j), Math.max(i, j) + 1)
}
export function removeRows(original: Cell[][], edits: Edits, ids: number[]) {
  const next = { ...edits }
  for (const index of ids) {
    if (index < 0) delete next[index]
    else if (original[index] && edits[index]?.action !== 'delete')
      next[index] = { action: 'delete', original: original[index], values: {} }
  }
  return next
}
export function bulkColumn(c: Column) {
  return !c.pk && !c.auto && !c.generated && !isBinary(c.type)
}
export function updateRows(
  original: Cell[][],
  edits: Edits,
  ids: number[],
  column: Column,
  j: number,
  value: Cell,
): Edits {
  const next = { ...edits }
  if (!bulkColumn(column)) throw new Error(tr('请选择非主键、非生成的普通字段'))
  if (!column.nullable && value === null) throw new Error(tr('该字段不允许 NULL'))
  const key = column.name
  for (const index of ids) {
    const prior = edits[index],
      row = original[index]
    if (prior?.action === 'delete' || (!row && prior?.action !== 'insert'))
      throw new Error(tr('有记录已删除，请重新选择。'))
    let values = { ...prior?.values }
    const has = Object.hasOwn(values, key)
    const matches = (v: Cell) => v === value || (v !== null && value !== null && String(v) === String(value))
    if (has && matches(values[key])) continue
    if (row && matches(row[j])) {
      if (!has) continue
      delete values[key]
    } else values = { ...values, [key]: value }
    if (!row) next[index] = { action: 'insert', values }
    else if (Object.keys(values).length) next[index] = { action: 'update', original: row, values }
    else delete next[index]
  }
  return next
}
