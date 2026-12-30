import type { Cell, Field } from '../../../shared/model'
import { tr } from '../../../shared/i18n'
import { isDefault, type GridRow } from '../gridSelection'

// Keys are typed values, never display strings. Undefined represents DEFAULT.
// Keep physical row and column ids even when columns are pinned or share names.
export type ValueKey = Cell | undefined
export type PageFilters = Map<number, Set<ValueKey>>
export type ValueCount = { key: ValueKey; count: number; label: string }

export const valueKey = (row: GridRow, field: Field, i: number): ValueKey =>
  isDefault(row, field) ? undefined : row.cells[i]

export function keyLabel(key: ValueKey) {
  if (key === undefined) return 'DEFAULT'
  if (key === null) return 'NULL'
  if (key === '') return tr('空字符串')
  if (typeof key === 'string') {
    // Distinguish literal markers, surrounding whitespace and textual numbers.
    if (
      key === 'NULL' ||
      key === 'DEFAULT' ||
      key === tr('空字符串') ||
      /^["\s]|\s$|[\t\r\n]|^(true|false|[+-]?(\d+\.)?\d+)$/i.test(key)
    )
      return JSON.stringify(key)
  }
  return String(key)
}

export function pageFilterRows(rows: GridRow[], fields: Field[], rules: PageFilters, except?: number) {
  if (!rules.size || (rules.size === 1 && except !== undefined && rules.has(except))) return rows
  const tests = Array.from(rules).filter(([i]) => i !== except && fields[i])
  return rows.filter((row) => tests.every(([i, set]) => set.has(valueKey(row, fields[i], i))))
}

// Facet counts respect other filters but never hide alternatives in this
// column. Retain a zero-count selection if an edit removed its last match.
export function pageValues(rows: GridRow[], fields: Field[], rules: PageFilters, i: number) {
  const values = new Map<ValueKey, ValueCount>()
  const add = (key: ValueKey, count: number) => {
    const current = values.get(key)
    if (current) current.count += count
    else values.set(key, { key, count, label: keyLabel(key) })
  }
  for (const row of pageFilterRows(rows, fields, rules, i)) add(valueKey(row, fields[i], i), 1)
  for (const key of rules.get(i) ?? []) add(key, 0)
  return [...values.values()].sort((a, b) => b.count - a.count)
}
