import { tr } from '../../shared/i18n'
import type { Field, Cell, Filter, Table, Change, Page, Column, Engine } from '../../shared/model'
import { compareDecimals, decimalKey } from '../../shared/decimal'
import { asCell, isNumeric } from '../../shared/sql/statements'
export const valText = (v: Cell) => (v === null ? 'NULL' : String(v))
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export type SortKey = { index: number; desc: boolean }

export function cycleSort(current: SortKey[], index: number, extend: boolean): SortKey[] {
  const keys = extend || (current.length === 1 && current[0].index === index) ? current : []
  const match = keys.find((key) => key.index === index)
  if (!match) return [...keys, { index, desc: false }]
  if (match.desc) return keys.filter((key) => key.index !== index)
  return keys.map((key) => (key.index === index ? { index, desc: true } : key))
}

function compareCells(a: Cell, b: Cell, numeric: boolean, mode: 'sort' | 'filter') {
  if (a === b) return 0
  if (a === null) return -1
  if (b === null) return 1
  if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b))
    return a < b ? -1 : 1
  if (numeric || (mode === 'filter' && typeof a === 'number')) {
    const result = compareDecimals(a, b)
    if (result !== undefined) return result
  }
  // Mixed SQLite expressions can return a number or a string on each row.
  // Comparing mixed pairs as text would create cycles such as 1.2 < "1.3" < 1.12 < 1.2.
  if (mode === 'sort') {
    const left = numeric ? decimalKey(a) !== undefined : Number.isFinite(a)
    const right = numeric ? decimalKey(b) !== undefined : Number.isFinite(b)
    if (left !== right) return left ? -1 : 1
  }
  return collator.compare(String(a), String(b))
}
export function compare(a: Cell, b: Cell, type: string, engine?: Engine) {
  return compareCells(a, b, isNumeric(type, engine), 'filter')
}
export function filterCells(
  rows: Cell[][],
  fields: Field[],
  search: string,
  filters: Filter[],
  sort?: SortKey | SortKey[],
  engine?: Engine,
) {
  const sorts = (!sort ? [] : Array.isArray(sort) ? sort : [sort]).map(({ index, desc }) => ({
    index,
    desc,
    numeric: isNumeric(fields[index].type, engine),
  }))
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
      const cmp = compare(v, f.value, fields[i].type, engine)
      return { eq: cmp === 0, ne: cmp !== 0, lt: cmp < 0, lte: cmp <= 0, gt: cmp > 0, gte: cmp >= 0 }[f.op]
    }
  })
  const filtered = rows.filter(
    (r) =>
      (!needle || r.some((v) => valText(v).toLowerCase().includes(needle))) &&
      predicates.every((fn) => fn(r)),
  )
  if (sorts.length)
    filtered.sort((a, b) => {
      for (const { index, desc, numeric } of sorts) {
        const result = compareCells(a[index], b[index], numeric, 'sort')
        if (result) return desc ? -result : result
      }
      return 0
    })
  return filtered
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
export function entryValue(c: Column, mode: 'default' | 'null' | 'value', raw: string, engine?: Engine) {
  if (mode === 'default') return undefined
  if (mode === 'null') {
    if (!c.nullable) throw new Error(c.name + tr(' 不允许 NULL'))
    return null
  }
  return asCell(c, raw, engine)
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
