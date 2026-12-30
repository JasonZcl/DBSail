import { tr } from '../../../shared/i18n'
import Papa from 'papaparse'
import { asCell, isBinary } from '../../../shared/sql/statements'
import type { Cell, Column, Table } from '../../../shared/model'
import { bulkColumn, type Edits } from './gridEdits'

export type PasteOptions = {
  mode: 'update' | 'insert'
  empty: 'text' | 'skip' | 'null'
  start: number
  columns: number[]
  indices: number[]
  exact?: boolean
  selectedWidth?: number
}
export const MAX_PASTE_CHARS = 2_000_000
export function parseTsv(raw: string) {
  if (raw.length > MAX_PASTE_CHARS) throw new Error(tr('粘贴内容超过 200 万字符，请拆分后重试。'))
  if (!raw) throw new Error(tr('请从表格中复制需要写入的值。'))
  // Excel appends one line terminator. Blank rows within the range are significant.
  const text = raw
    .replace(/^\ufeff/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n$/, '')
  if (text.includes('\0')) throw new Error(tr('粘贴内容中含有无法写入的空字符。'))
  if (!text) return [['']]
  const rows: string[][] = []
  let cells = 0
  Papa.parse<string[]>(text, {
    delimiter: '\t',
    newline: '\n',
    skipEmptyLines: false,
    dynamicTyping: false,
    step(result, parser) {
      if (result.errors.length) {
        parser.abort()
        throw new Error(tr('第 ') + (rows.length + 1) + tr(' 行引号不匹配。'))
      }
      const row = result.data
      if (rows.length >= 1000 || row.length > 1000 || (cells += row.length) > 100000) {
        parser.abort()
        throw new Error(tr('粘贴范围最多 1,000 行、1,000 列和 10 万个单元格。'))
      }
      if (rows.length && row.length !== rows[0].length) {
        parser.abort()
        throw new Error(
          tr('第 ') + (rows.length + 1) + tr(' 行的列数与第一行不同。请从表格中复制完整矩形区域。'),
        )
      }
      rows.push(row)
    },
  })
  return rows
}
export const canPaste = (c: Column, insert: boolean) =>
  insert ? !c.generated && !isBinary(c.type) : bulkColumn(c)
const equal = (a: Cell, b: Cell) => a === b || (a !== null && b !== null && String(a) === String(b))
type Sample = { index: number; before: (Cell | undefined)[]; after: (Cell | undefined)[] }
export function planPaste(
  table: Table,
  original: Cell[][],
  edits: Edits,
  data: string[][],
  opts: PasteOptions,
) {
  const insert = opts.mode === 'insert'
  const width = data[0]?.length
  if (!width || !data.length) throw new Error(tr('请粘贴需要写入的值。'))
  if (!insert && opts.selectedWidth !== undefined && width !== opts.selectedWidth)
    throw new Error(tr('请粘贴与选区宽度一致的 {0} 列数据。', opts.selectedWidth))
  const from = opts.columns.indexOf(opts.start)
  if (from < 0 || from + width > opts.columns.length)
    throw new Error(tr('从起始字段开始的可见列不足，请调整起点或粘贴范围。'))
  const columns = opts.columns.slice(from, from + width)
  const fields = columns.map((i) => table.columns[i])
  const blocked = fields.find((c) => !canPaste(c, insert))
  if (blocked) throw new Error(blocked.name + tr(' 不允许批量写入。请调整起始字段，或在表格中隐藏该列。'))
  if (!insert) {
    if (!table.columns.some((c) => c.pk) || table.columns.some((c) => c.pk && isBinary(c.type)))
      throw new Error(tr('表缺少可编辑的主键。'))
    if (opts.exact && data.length !== opts.indices.length)
      throw new Error(tr('请粘贴与所选 ') + opts.indices.length + tr(' 行数量一致的数据。'))
    if (data.length > opts.indices.length)
      throw new Error(tr('从当前行到本页结尾的行数不足。可改为新增记录。'))
  }
  const base = Math.min(0, ...Object.keys(edits).map(Number)) - data.length
  const next = { ...edits }
  let count = 0,
    changed = 0
  const sample: Sample[] = []
  const required = insert
    ? table.columns.filter((c) => !c.nullable && !c.auto && !c.generated && c.default == null)
    : []
  for (const [i, row] of data.entries()) {
    const index = insert ? base + i : opts.indices[i]
    const prior = edits[index],
      old = original[index]
    if (!insert && ((!old && prior?.action !== 'insert') || prior?.action === 'delete'))
      throw new Error(tr('第 ') + (i + 1) + tr(' 行已删除，请重新选择。'))
    const values: Record<string, Cell> = Object.assign(Object.create(null), prior?.values)
    const before: (Cell | undefined)[] = [],
      after: (Cell | undefined)[] = []
    let modified = 0
    for (const [j, c] of fields.entries()) {
      const k = c.name,
        fieldIndex = columns[j]
      const existing = Object.hasOwn(values, k) ? values[k] : old?.[fieldIndex]
      before.push(existing)
      const raw = row[j]
      if (raw === '' && opts.empty === 'skip') {
        after.push(existing)
        continue
      }
      let cell: Cell
      try {
        if (raw === '' && opts.empty === 'null') {
          if (!c.nullable) throw new Error(k + tr(' 不允许 NULL'))
          cell = null
        } else cell = asCell(c, raw)
      } catch (error) {
        throw new Error(
          tr('第 ') + (i + 1) + tr(' 行，第 ') + (j + 1) + tr(' 列，') + (error as Error).message,
        )
      }
      after.push(cell)
      if (existing !== undefined && equal(existing, cell)) continue
      if (old && equal(old[fieldIndex], cell)) delete values[k]
      else values[k] = cell
      modified++
    }
    if (insert) {
      const missing = required.find((c) => !Object.hasOwn(values, c.name))
      if (missing) throw new Error(tr('新增第 ') + (i + 1) + tr(' 行缺少必填字段 ') + missing.name + '。')
      if (!modified) throw new Error(tr('第 ') + (i + 1) + tr(' 行没有可写的字段。'))
    }
    if (sample.length < 10) sample.push({ index, before, after })
    if (!modified) continue
    changed += modified
    count++
    if (!old) next[index] = { action: 'insert', values: { ...values } }
    else if (Object.keys(values).length)
      next[index] = { action: 'update', values: { ...values }, original: old }
    else delete next[index]
  }
  if (Object.keys(next).length > 1000)
    throw new Error(tr('与已有修改合计超过 1,000 项，请先提交或减少所选行数。'))
  return { next, fields, count, changed, sample, total: data.length }
}
