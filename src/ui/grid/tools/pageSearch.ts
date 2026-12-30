import { binaryField } from '../../../shared/sql/results'
import { isDefault, type Block } from '../gridSelection'

export type FindOptions = {
  text: string
  mode: 'text' | 'null' | 'blank' | 'default'
  exact: boolean
  sensitive: boolean
  scope: 'page' | 'selection' | number
}
export type FindScope = { rows: Set<number>; fields: Set<number> }

export function findScope(block?: Block): FindScope | undefined {
  if (!block) return
  return {
    rows: new Set(block.rows.map((r) => r.index)),
    fields: new Set(block.fields.map((f) => f.i)),
  }
}

function literal(text: string) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
}

// The grid may show only the first few characters of a long value.
// Reveal the match in context without changing the cell's displayed value.
export function matchExcerpt(value: string, { mode, text, sensitive }: FindOptions) {
  if (mode !== 'text' || !text || (value.length < 28 && !/[\r\n]/.test(value))) return
  const index = sensitive ? value.indexOf(text) : value.search(literal(text))
  if (index < 0) return
  const start = Math.max(0, index - 35),
    end = index + text.length
  const crop = (pos: number) => (pos > 0 && (value.charCodeAt(pos) & 0xfc00) === 0xdc00 ? pos - 1 : pos)
  return {
    prefix: (start ? '…' : '') + value.slice(crop(start), index).replace(/\r\n?|\n/g, '↵'),
    hit: value.slice(index, end),
    suffix: value.slice(end, crop(end + 64)).replace(/\r\n?|\n/g, '↵') + (value.length > end + 64 ? '…' : ''),
  }
}

// A hit identifies a cell, not a substring. Positions are in display order,
// independent of the rendered (virtualized) rows and physical column names.
export function* findCells({ rows, fields }: Block, options: FindOptions, selection?: FindScope) {
  const { text, mode, exact, sensitive, scope } = options
  const positions: number[] = []
  const mask = new Uint8Array(rows.length * fields.length)
  if ((mode === 'text' && !text) || (scope === 'selection' && !selection)) return { positions, mask }
  const test = mode === 'text' && !sensitive ? literal(text) : undefined
  const matches = (value: string) => {
    if (!test) return exact ? text === value : value.includes(text)
    if (!exact) return test.test(value)
    const match = test.exec(value)
    return match !== null && match[0].length === value.length
  }
  const enabled = fields.flatMap((field, k) => {
    if (scope === 'selection' && !selection!.fields.has(field.i)) return []
    if (typeof scope === 'number' && scope !== field.i) return []
    return [{ field, k, binary: binaryField(field) }]
  })
  let work = 0
  for (const [i, row] of rows.entries()) {
    if (scope === 'selection' && !selection!.rows.has(row.index)) continue
    for (const { field, k, binary } of enabled) {
      const missing = isDefault(row, field)
      const value = row.cells[field.i]
      const hit = missing
        ? mode === 'default'
        : value === null
          ? mode === 'null'
          : binary
            ? false
            : mode === 'blank'
              ? value === ''
              : mode === 'text' && matches(String(value))
      if (hit) {
        const n = i * fields.length + k
        positions.push(n)
        mask[n] = 1
      }
      work += 64 + (typeof value === 'string' ? value.length : 0)
      if (work >= 65536) {
        work = 0
        yield
      }
    }
  }
  return { positions, mask }
}
