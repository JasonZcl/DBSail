import { tr } from '../shared/i18n'
import type { Field, Cell, Filter, Table, Change, Page, Column } from '../shared/model'
import { compareDecimals } from '../shared/decimal'
import { asCell, isNumeric } from '../shared/sql'
export const valText = (v: Cell) => (v === null ? 'NULL' : String(v))
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export function compare(a: Cell, b: Cell, type: string) {
  if (a === b) return 0
  if (a === null) return -1
  if (b === null) return 1
  if (isNumeric(type)) {
    const result = compareDecimals(a, b)
    if (result !== undefined) return result
  }
  return collator.compare(String(a), String(b))
}
export function filterCells(
  rows: Cell[][],
  fields: Field[],
  search: string,
  filters: Filter[],
  sort?: { index: number; desc: boolean },
) {
  const needle = search.toLowerCase()
  const predicates = filters.map((f) => {
    const i = fields.findIndex((c) => c.name === f.column)
    return (row: Cell[]) => {
      const v = row[i]
      if (f.op === 'isnull') return v === null
      if (f.op === 'notnull') return v !== null
      if (v === null || i < 0) return false
      if (f.op === 'contains') return valText(v).toLowerCase().includes(f.value.toLowerCase())
      if (f.op === 'starts') return valText(v).toLowerCase().startsWith(f.value.toLowerCase())
      const cmp = compare(v, f.value, fields[i].type)
      return { eq: cmp === 0, ne: cmp !== 0, lt: cmp < 0, lte: cmp <= 0, gt: cmp > 0, gte: cmp >= 0 }[f.op]
    }
  })
  const filtered = rows.filter(
    (r) =>
      (!needle || r.some((v) => valText(v).toLowerCase().includes(needle))) &&
      predicates.every((fn) => fn(r)),
  )
  if (sort)
    filtered.sort(
      (ra, rb) => compare(ra[sort.index], rb[sort.index], fields[sort.index].type) * (sort.desc ? -1 : 1),
    )
  return filtered
}
export function uniqueNames(fields: Field[]) {
  const taken = new Set<string>()
  return fields.map((f, index) => {
    const base = f.name || 'column_' + (index + 1)
    let name = base,
      i = 2
    while (taken.has(name)) name = base + '_' + i++
    taken.add(name)
    return name
  })
}
export function widthFor(f: Field) {
  const min = Math.min(350, Math.max(90, f.name.replace(/[^\x00-\xff]/g, 'ww').length * 8 + 59))
  if (/date|time/i.test(f.type) || /^(created_at|updated_at)$/i.test(f.name)) return Math.max(min, 198)
  if (/_no$|email|url|address|content|query|^sql$/i.test(f.name))
    return Math.max(min, f.name.endsWith('_no') ? 168 : 208)
  if (/^(amount|price|total|revenue|sales|quantity)$/i.test(f.name)) return Math.max(123, min)
  if (isNumeric(f.type)) return Math.max(min, 97)
  if (/city|channel|status/i.test(f.name)) return Math.max(110, min)
  return Math.max(141, min)
}
export function entryValue(c: Column, mode: 'default' | 'null' | 'value', raw: string) {
  if (mode === 'default') return undefined
  if (mode === 'null') {
    if (!c.nullable) throw new Error(c.name + tr(' 不允许 NULL'))
    return null
  }
  return asCell(c, raw)
}
export function visibleRows(page: Page, edits: Record<number, Change>, table: Table) {
  const keys = Object.keys(edits)
    .map(Number)
    .filter((i) => i < 0)
    .sort((a, b) => a - b)
  return [...keys, ...page.rows.map((_, i) => i)].map((index) => {
    const ch = edits[index]
    const row = page.rows[index]
    return {
      index,
      change: ch,
      cells: !ch
        ? row
        : table.columns.map((c, idx) =>
            Object.hasOwn(ch.values, c.name) ? ch.values[c.name] : (row?.[idx] ?? null),
          ),
    }
  })
}
export const statusTone = (v: Cell) =>
  (
    ({
      已完成: 'success',
      成功: 'success',
      已发货: 'blue',
      已付款: 'violet',
      待付款: 'orange',
      已取消: 'gray',
      已退款: 'red',
      active: 'success',
      pending: 'orange',
      completed: 'success',
      failed: 'red',
      cancelled: 'gray',
      paid: 'success',
      shipped: 'blue',
    }) as Record<string, string>
  )[String(v).toLowerCase()]
