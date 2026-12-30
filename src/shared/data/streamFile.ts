import { tr } from '../i18n'
import { parseFile } from './exchange'
import { MAX_TRANSFER, type Cell } from '../model'
export type StreamFormat = 'csv' | 'tsv' | 'jsonl'
export interface FilePreview {
  format: StreamFormat
  columns: string[]
  rows: Cell[][]
  typeSample: Cell[]
  count: number
  delimiter?: string
}
interface ReadOptions {
  signal?: AbortSignal
  progress?: (percent: number) => void
  blockBytes?: number
}
const maxRow = 1024 * 1024
export const maxStreamFile = 2 * 1024 * 1024 * 1024
const delimiters = [',', '\t', ';', '|']
function separator(header: string) {
  let quoted = false
  const counts = delimiters.map(() => 0)
  for (const ch of header) {
    if (ch === '"') quoted = !quoted
    else if (!quoted) {
      const i = delimiters.indexOf(ch)
      if (i >= 0) counts[i]++
    }
  }
  return delimiters[counts.indexOf(Math.max(...counts))]
}
// Preserve CRLF and escaped quotes inside quoted CSV fields, even when the
// quote pair, line ending, or a UTF-8 codepoint straddles two file slices.
async function* records(file: Blob, json: boolean, options: ReadOptions) {
  if (file.size > maxStreamFile) throw new Error(tr('单个文件不能超过 2 GiB。'))
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const step = options.blockBytes || 128 * 1024
  let pending = '',
    quoted = false,
    percent = -1
  for (let start = 0; start < file.size; start += step) {
    options.signal?.throwIfAborted()
    const end = Math.min(file.size, start + step)
    const bytes = await file.slice(start, end).arrayBuffer()
    let text
    try {
      text = decoder.decode(bytes, { stream: end !== file.size })
    } catch {
      throw new Error(tr('文件不是有效的 UTF-8，请转换编码后重试。'))
    }
    let from = 0
    for (let i = 0; i < text.length; i++) {
      const c = text[i]
      if (c === '"' && !json) quoted = !quoted
      if (quoted || (c !== '\r' && c !== '\n')) continue
      const line = pending + text.slice(from, i)
      if (line.length > maxRow) throw new Error(tr('单条记录过长，请将每条记录控制在 100 万字符以内。'))
      if (line.length && (!json || line.trim())) yield line
      from = i + 1
      pending = ''
    }
    pending += text.slice(from)
    if (pending.length > maxRow) throw new Error(tr('单条记录过长或 CSV 引号未闭合。'))
    const next = Math.floor((100 * end) / file.size)
    if (next !== percent) {
      options.progress?.(next)
      percent = next
    }
  }
  options.signal?.throwIfAborted()
  if (quoted) throw new Error(tr('CSV 末尾存在未闭合的双引号。'))
  if (pending && (!json || pending.trim())) yield pending
}
function csvFields(line: string, delimiter: string, number: number) {
  const fields: string[] = []
  let value = '',
    quoted = false,
    closed = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c !== '"') value += c
      else if (line[i + 1] === '"') {
        value += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (c === delimiter) {
      fields.push(value)
      value = ''
      closed = false
      if (fields.length >= 1000) throw new Error(tr('文件最多支持 1,000 列。'))
    } else if (c === '"' && !value && !closed) quoted = true
    else if (closed && /\s/.test(c)) continue
    else if (c === '"' || closed) throw new Error(tr('CSV 第 ') + number + tr(' 条记录的双引号位置不合法。'))
    else value += c
  }
  if (quoted) throw new Error(tr('CSV 第 ') + number + tr(' 条记录的双引号未闭合。'))
  fields.push(value)
  return fields
}
function validateNames(names: string[]) {
  if (
    !names.length ||
    names.length > 1000 ||
    names.some((c) => !c.trim() || c.length > 512) ||
    new Set(names).size !== names.length
  )
    throw new Error(tr('文件最多支持 1,000 列，列名不能为空、重复或超过 512 字符。'))
}
function objectLine(line: string, n: number) {
  try {
    const data = parseFile('[' + line + ']', 'json')
    if (data.rows.length !== 1) throw new Error(tr('每行只能有一个对象。'))
    return data
  } catch {
    throw new Error(tr('JSONL 第 ') + n + tr(' 条记录无效，请确保每行是一个非空 JSON 对象。'))
  }
}
const mergeType = (prev: Cell | undefined, next: Cell): Cell => {
  if (prev == null) return next
  if (next === null) return prev
  if (typeof prev !== typeof next) return ''
  if (typeof prev === 'number' && typeof next === 'number')
    return Number.isSafeInteger(prev) && Number.isSafeInteger(next) ? 0 : 0.5
  return typeof prev === 'string' ? '' : prev
}

export async function previewFile(
  file: Blob,
  format: StreamFormat,
  options: ReadOptions = {},
): Promise<FilePreview> {
  const json = format === 'jsonl'
  const result: FilePreview = { columns: [], rows: [], count: 0, format, typeSample: [] }
  const keys = new Map<string, number>()
  const note = (i: number, v: Cell) => {
    result.typeSample[i] = mergeType(result.typeSample[i], typeof v === 'string' ? '' : v)
  }
  for await (const line of records(file, json, options)) {
    const preview = result.rows.length < 5
    if (!json && result.columns.length === 0) {
      result.delimiter = format === 'tsv' ? '\t' : separator(line)
      result.columns = csvFields(line, result.delimiter, 1).map((s) => s.trim())
      validateNames(result.columns)
      continue
    }
    result.count++
    if (result.count > MAX_TRANSFER) throw new Error(tr('文件超过 1,000 万行，请拆分后再导入。'))
    if (json) {
      const data = objectLine(line, result.count)
      const sample: Cell[] = []
      data.columns.forEach((key, i) => {
        let at = keys.get(key)
        if (at === undefined) {
          at = result.columns.length
          keys.set(key, at)
          result.columns.push(key)
          if (keys.size > 1000) throw new Error(tr('文件最多支持 1,000 列。'))
        }
        const v = data.rows[0][i]
        note(at, v)
        if (preview) sample[at] = v
      })
      if (preview) result.rows.push(sample)
    } else {
      const row = csvFields(line, result.delimiter!, result.count + 1)
      if (row.length !== result.columns.length)
        throw new Error(tr('CSV 第 ') + (result.count + 1) + tr(' 条记录的列数与表头不同。'))
      if (preview) result.rows.push(row)
    }
  }
  if (!result.count) throw new Error(tr('文件中没有可导入的数据。'))
  validateNames(result.columns)
  result.typeSample = result.columns.map((_, i) => result.typeSample[i] ?? null)
  result.rows = result.rows.map((row) => result.columns.map((_, i) => row[i] ?? null))
  return result
}

export async function* importBatches(
  file: Blob,
  preview: FilePreview,
  indices: number[],
  emptyNull: boolean,
  options: ReadOptions = {},
) {
  const { columns, format, delimiter, count } = preview
  if (!indices.length || indices.some((i) => !Number.isInteger(i) || i < 0 || i >= columns.length))
    throw new Error(tr('文件列映射无效。'))
  const json = format === 'jsonl'
  const known = new Map(columns.map((name, i) => [name, i]))
  let header = !json,
    n = 0,
    size = 0
  let rows: Cell[][] = []
  for await (const line of records(file, json, options)) {
    if (header) {
      header = false
      const names = csvFields(line, delimiter!, 1).map((c) => c.trim())
      if (names.length !== columns.length || names.some((c, i) => c !== columns[i]))
        throw new Error(tr('文件表头与预览不一致，请重新选择文件。'))
      continue
    }
    if (++n > count) throw new Error(tr('文件行数超过预览，已停止导入。'))
    let row: Cell[]
    if (json) {
      const data = objectLine(line, n)
      row = []
      data.columns.forEach((key, i) => {
        const j = known.get(key)
        if (j === undefined) throw new Error(tr('文件新增字段，请重新选择文件。'))
        row[j] = data.rows[0][i]
      })
    } else {
      row = csvFields(line, delimiter!, n + 1)
      if (row.length !== columns.length) throw new Error(tr('文件列数与预览不一致。'))
    }
    const selected = indices.map((i) => (!json && emptyNull && row[i] === '' ? null : (row[i] ?? null)))
    const cost = JSON.stringify(selected).length + 1
    if (
      rows.length &&
      (rows.length >= 1000 || size + cost > 512 * 1024 || rows.length * indices.length >= 50000)
    ) {
      yield rows
      options.signal?.throwIfAborted()
      rows = []
      size = 0
    }
    rows.push(selected)
    size += cost
  }
  if (n !== count) throw new Error(tr('文件行数与预览不一致，已停止导入。'))
  if (rows.length) yield rows
}
