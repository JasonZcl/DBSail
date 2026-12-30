import { tr } from '../../../shared/i18n'
import { decimalKey } from '../../../shared/decimal'
import { binaryField } from '../../../shared/sql/results'
import { isNumeric } from '../../../shared/sql/statements'
import type { Cell, Column, Engine, Table } from '../../../shared/model'
import { entryValue } from '../gridLogic'
import type { Edits } from './gridEdits'
import { isDefault, type GridRow } from '../gridSelection'

export type RowEntry = { mode: 'value' | 'null' | 'default'; text: string }
export type CloneInputs = Map<number, Map<number, RowEntry>>

export const skipClone = (column: Column) => column.auto || column.generated || binaryField(column)
export const required = (c: Column) => !c.nullable && !c.generated && !c.auto && c.default === null

// Leave generated keys to the server. A user-assigned single key must
// be supplied afresh. Preserve composite key components for editing.
export function cloneEntries(table: Table, row: GridRow, overrides?: Map<number, RowEntry>) {
  const single = table.columns.filter((c) => c.pk).length === 1
  return table.columns.map((c, i): RowEntry => {
    if (skipClone(c)) return { mode: 'default', text: '' }
    const override = overrides?.get(i)
    if (override) return override
    if (c.pk && (single || c.default !== null))
      return { mode: c.default !== null ? 'default' : 'value', text: '' }
    if (isDefault(row, c)) return { mode: 'default', text: '' }
    const value = row.cells[i]
    return value === null ? { mode: 'null', text: '' } : { mode: 'value', text: String(value) }
  })
}

function keyOf(keys: Column[], values: (key: Column) => Cell | undefined, engine: Engine) {
  if (!keys.length) return
  const parts: string[] = []
  for (const key of keys) {
    const v = values(key)
    if (v == null) return
    parts.push(isNumeric(key.type, engine) ? (decimalKey(v) ?? String(v)) : String(v))
  }
  return JSON.stringify(parts)
}

export class CloneError extends Error {
  constructor(
    public source: number,
    message: string,
    public field?: number,
  ) {
    super(message)
  }
}

// Construct the entire insert set before passing it to stageMany. No page,
// source row or existing undo entry is mutated, even if the last row fails.
export function planClones(
  table: Table,
  engine: Engine,
  page: GridRow[],
  sources: GridRow[],
  edits: Edits,
  inputs: CloneInputs,
) {
  if (table.kind !== 'table' || table.transactional === false || !sources.length)
    throw new Error(tr('无法克隆所选行'))
  if (sources.length + Object.keys(edits).length > 1000)
    throw new Error(tr('一次最多暂存 1,000 项变更，请先提交部分记录。'))
  const first = Math.min(0, ...Object.keys(edits).map(Number)) - sources.length
  const next = { ...edits }
  const primary = table.columns.filter((c) => c.pk)
  const keys = new Set<string>()
  if (primary.length && !primary.some(skipClone)) {
    const positions = new Map(table.columns.map((c, i) => [c, i]))
    for (const r of page) {
      const key = keyOf(primary, (c) => (isDefault(r, c) ? undefined : r.cells[positions.get(c)!]), engine)
      if (key !== undefined) keys.add(key)
    }
  }
  sources.forEach((row, n) => {
    if (row.change?.action === 'delete' || row.cells.length !== table.columns.length)
      throw new CloneError(n, tr('无法克隆所选行'))
    const overrides = inputs.get(row.index)
    const data = cloneEntries(table, row, overrides)
    const entries: [string, Cell][] = []
    table.columns.forEach((c, i) => {
      const item = data[i]
      if (skipClone(c)) {
        if (required(c)) throw new CloneError(n, tr('必填的二进制字段 {0} 没有默认值，无法克隆。', c.name), i)
        return
      }
      if (
        (item.mode === 'default' && required(c)) ||
        (c.pk && (item.mode === 'null' || (item.mode === 'value' && !item.text.trim())))
      )
        throw new CloneError(n, tr('请填写 {0}', c.name), i)
      try {
        // Reuse untouched values, including multiline strings, booleans,
        // long decimals and strings with leading zeros.
        const value =
          !overrides?.has(i) && item.mode === 'value'
            ? row.cells[i]
            : entryValue(c, item.mode, item.text, engine)
        if (value !== undefined) entries.push([c.name, value])
      } catch (error) {
        throw new CloneError(n, (error as Error).message, i)
      }
    })
    const values = Object.fromEntries(entries)
    const key = keyOf(primary, (c) => (Object.hasOwn(values, c.name) ? values[c.name] : undefined), engine)
    if (key !== undefined) {
      if (keys.has(key))
        throw new CloneError(
          n,
          tr('主键与本页或本次克隆的记录重复，请修改主键。'),
          table.columns.indexOf(primary[0]),
        )
      keys.add(key)
    }
    next[first + n] = { action: 'insert', values }
  })
  return { next, first }
}
