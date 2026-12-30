import type { Cell, Change, Engine, Field } from '../../shared/model'
import { tr } from '../../shared/i18n'
import { binaryField, uniqueNames, ValueSummary } from '../../shared/sql/results'
import { isNumeric } from '../../shared/sql/statements'
import { valText } from './gridLogic'

export type GridRow = { index: number; cells: Cell[]; change?: Change }
export type GridField = Field & { i: number }
export type Point = { i: number; j: number }
export type Selection = { i?: number; j: number; from?: Point; wholeColumn?: boolean }
export type Block = { rows: GridRow[]; fields: GridField[] }

// Endpoints use stable physical ids, but the rectangle is in display order.
// New rows have negative ids and a pinned column can precede its neighbours.
export function cellRange(rows: GridRow[], visible: GridField[], selected?: Selection) {
  if (!selected?.from || selected.i === undefined) return
  const from = selected.from
  const a = rows.findIndex((r) => r.index === from.i)
  const b = rows.findIndex((r) => r.index === selected.i)
  const x = visible.findIndex((f) => f.i === from.j)
  const y = visible.findIndex((f) => f.i === selected.j)
  // Selecting the column of a one-row page must still scope copy and export
  // to that column. A collapsed drag, by contrast, is an ordinary active cell.
  if (Math.min(a, b, x, y) < 0 || (!selected.wholeColumn && a === b && x === y)) return
  const top = Math.min(a, b)
  const bottom = Math.max(a, b)
  const left = Math.min(x, y)
  const right = Math.max(x, y)
  return {
    rows: rows.slice(top, bottom + 1),
    fields: visible.slice(left, right + 1),
    top,
    bottom,
    left,
    right,
    contains: (row: number, column: number) =>
      row >= top && row <= bottom && column >= left && column <= right,
  }
}

export const isDefault = (row: GridRow, field: Field) =>
  row.index < 0 && !Object.hasOwn(row.change?.values ?? {}, field.name)

export function quoteTsv(text: string) {
  // Quote empty cells too. A final one-column empty row is otherwise
  // indistinguishable from a spreadsheet's optional trailing newline.
  return text === '' || /[\t\r\n"]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
}

export function blockTsv({ rows, fields }: Block, headers = false) {
  const lines = headers ? [fields.map((field) => quoteTsv(field.name)).join('\t')] : []
  for (const row of rows) {
    lines.push(
      fields
        .map((field) => (isDefault(row, field) ? 'DEFAULT' : quoteTsv(valText(row.cells[field.i]))))
        .join('\t'),
    )
  }
  return lines.join('\n')
}

export function blockJson({ rows, fields }: Block) {
  const names = uniqueNames(fields)
  return JSON.stringify(
    rows.map((row) =>
      Object.fromEntries(
        fields.map((field, k) => [names[k], isDefault(row, field) ? undefined : row.cells[field.i]]),
      ),
    ),
    null,
    2,
  )
}

// Large rectangles may include virtualized cells well beyond the viewport.
// Yield regularly, so the UI can abandon a superseded selection without ever
// showing or copying a partially accumulated total.
export type GridStats = ReturnType<ValueSummary['result']> & {
  cells: number
  blanks: number
  defaults: number
  binary: number
}
export function* summarizeBlock({ rows, fields }: Block, engine: Engine): Generator<void, GridStats> {
  const columns = fields.map((f) => ({
    field: f,
    binary: binaryField(f),
    numeric: isNumeric(f.type, engine),
  }))
  const summary = new ValueSummary(100_000)
  const cells = rows.length * fields.length
  let blanks = 0,
    defaults = 0,
    binary = 0,
    seen = 0
  for (const row of rows) {
    for (const column of columns) {
      const v = row.cells[column.field.i]
      if (isDefault(row, column.field)) defaults++
      else if (v === null) blanks++
      else if (column.binary) binary++
      else summary.add(v, column.numeric || typeof v === 'number')
      if (++seen % 1024 === 0 && seen < cells) yield
    }
  }
  return { ...summary.result(), cells, blanks, defaults, binary }
}

export function statEntries(s: GridStats) {
  const entries: [string, string][] = [
    [tr('单元格数'), String(s.cells)],
    [tr('非空数'), String(s.count + s.binary)],
    [tr('空值数'), String(s.blanks)],
  ]
  if (s.defaults) entries.push(['DEFAULT', String(s.defaults)])
  if (s.binary) entries.push([tr('二进制值'), String(s.binary)])
  if (s.distinct !== undefined && !s.binary) entries.push([tr('去重数'), String(s.distinct)])
  entries.push([tr('数值个数'), String(s.numbers)])
  if (s.invalid) entries.push([tr('无效数值'), String(s.invalid)])
  if (s.sum !== null)
    entries.push(
      [tr('合计'), s.sum],
      [tr('平均值'), s.average!],
      [tr('最小值'), String(s.min)],
      [tr('最大值'), String(s.max)],
    )
  return entries
}
export function statsTsv(s: GridStats) {
  return statEntries(s)
    .map((pair) => pair.join('\t'))
    .join('\n')
}
