import { binaryField } from '../../../shared/sql/results'
import { tr } from '../../../shared/i18n'
import { isDefault, quoteTsv, type Block, type GridField, type GridRow } from '../gridSelection'
import { valText } from '../gridLogic'

export type Address = { row: GridRow; field: GridField }
export type Pair = [Address, Address]

export const recordNumber = (row: GridRow, offset: number) =>
  row.index < 0 ? '+' + -row.index : String(row.index + 1 + offset)
export const fieldName = (field: GridField) => '#' + (field.i + 1) + ' · ' + field.name

export function pairFor(
  page: Block,
  focus?: Address,
  range?: Block,
  marked: GridRow[] = [],
): Pair | undefined {
  const { rows, fields } = page
  if (!rows.length || !fields.length || rows.length * fields.length < 2) return
  if (range && range.rows.length * range.fields.length > 1)
    return [
      { row: range.rows[0], field: range.fields[0] },
      { row: range.rows.at(-1)!, field: range.fields.at(-1)! },
    ]
  const first = focus ?? { row: rows[0], field: fields[0] }
  if (marked.length >= 2)
    return [
      { row: marked[0], field: first.field },
      { row: marked.at(-1)!, field: first.field },
    ]
  if (rows.length > 1) return [first, { ...first, row: rows[(rows.indexOf(first.row) + 1) % rows.length] }]
  return [first, { ...first, field: fields[(fields.indexOf(first.field) + 1) % fields.length] }]
}

// NULL, an unassigned draft, and the literal strings "NULL"/"DEFAULT" must
// stay distinct. A binary preview is not the underlying data.
export function valueAt(row: GridRow, field: GridField) {
  if (isDefault(row, field)) return { kind: 'default', text: 'DEFAULT' } as const
  const value = row.cells[field.i]
  if (value === null) return { kind: 'null', text: 'NULL' } as const
  if (binaryField(field)) return { kind: 'binary', text: tr('二进制值') } as const
  if (value === '') return { kind: 'blank', text: '' } as const
  const kind = typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'string'
  return { kind, text: valText(value) } as const
}

export function sameValue(a: ReturnType<typeof valueAt>, b: ReturnType<typeof valueAt>) {
  if (a.kind === 'binary' || b.kind === 'binary') return undefined
  return a.kind === b.kind && a.text === b.text
}

// Highlight the changed span in linear time, without splitting an emoji
// or allocating an array for each character of a multi-megabyte value.
export function changedSpan(a: string, b: string) {
  const n = Math.min(a.length, b.length)
  let start = 0,
    tail = 0
  while (start < n && a.charCodeAt(start) === b.charCodeAt(start)) start++
  const low = (s: string, k: number) => (s.charCodeAt(k) & 0xfc00) === 0xdc00
  if (start && (low(a, start) || low(b, start))) start--
  while (tail < n - start && a.charCodeAt(a.length - 1 - tail) === b.charCodeAt(b.length - 1 - tail)) tail++
  if (tail && (low(a, a.length - tail) || low(b, b.length - tail))) tail--
  return { start, tail }
}

// The result contains physical ids so pinning and duplicate labels are safe.
// Unknown binary comparisons are not silently reported as differences.
export function* differentFields({ fields, rows }: Block) {
  const ids = new Set<number>()
  let work = 0
  if (rows.length < 2) return ids
  for (const field of fields) {
    if (binaryField(field)) continue
    const missing = isDefault(rows[0], field)
    const first = rows[0].cells[field.i]
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i]
      const value = row.cells[field.i]
      if (isDefault(row, field) !== missing || (!missing && first !== value)) {
        ids.add(field.i)
        break
      }
      work += 64 + (typeof value === 'string' ? value.length : 0)
      if (work >= 65536) {
        work = 0
        yield
      }
    }
  }
  return ids
}

export function transposeTsv({ rows, fields }: Block, offset: number) {
  const lines = [[tr('字段'), ...rows.map((r) => recordNumber(r, offset))].join('\t')]
  for (const f of fields) {
    lines.push(
      [
        quoteTsv(f.name),
        ...rows.map((row) => (isDefault(row, f) ? 'DEFAULT' : quoteTsv(valText(row.cells[f.i])))),
      ].join('\t'),
    )
  }
  return lines.join('\n')
}

export type Difference = [start: number, end: number]
export type CellDiff = [Difference, Difference]

function region(a: string, b: string, x = 0, y = 0): CellDiff {
  const { start, tail } = changedSpan(a, b)
  return [
    [x + start, x + a.length - tail],
    [y + start, y + b.length - tail],
  ]
}

// A bounded alignment keeps nearby edits separate without making time or
// memory depend quadratically on the size of a long text / JSON document.
export function cellDifferences(a: string, b: string): CellDiff[] {
  if (a === b) return []
  const whole = region(a, b)
  const [[from, left], [, right]] = whole
  const n = left - from,
    m = right - from
  if (!n || !m) return [whole]
  const out: CellDiff[] = []
  if (n + m <= 4096 && n * m <= 200000) {
    // Iterate code points. Offsets fed back into slice are UTF-16 indices.
    const x = Array.from(a.slice(from, left)),
      y = Array.from(b.slice(from, right))
    const width = y.length + 1
    const common = new Uint16Array((x.length + 1) * width)
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        const k = i * width + j
        common[k] = x[i] === y[j] ? 1 + common[k + width + 1] : Math.max(common[k + width], common[k + 1])
      }
    }
    let i = 0,
      j = 0,
      u = from,
      v = from
    while (i < x.length || j < y.length) {
      if (x[i] === y[j]) {
        u += x[i++].length
        v += y[j++].length
        continue
      }
      const l = u,
        r = v
      while (x[i] !== y[j]) {
        const k = i * width + j
        if (j >= y.length || (i < x.length && common[k + width] >= common[k + 1])) u += x[i++].length
        else v += y[j++].length
      }
      out.push([
        [l, u],
        [r, v],
      ])
      if (out.length > 128) return [whole]
    }
    return out
  }
  // For large values keep the scan linear. Align like-numbered lines
  // when possible, falling back to a single span for unaligned blocks.
  let i = from,
    j = from
  while (i < left && j < right) {
    const p = a.indexOf('\n', i),
      q = b.indexOf('\n', j)
    const endA = p < 0 || p >= left ? left : p + 1,
      endB = q < 0 || q >= right ? right : q + 1
    const s = a.slice(i, endA),
      t = b.slice(j, endB)
    if (s !== t) out.push(region(s, t, i, j))
    if (out.length > 128) return [whole]
    i = endA
    j = endB
  }
  return i === left && j === right ? out : [whole]
}
