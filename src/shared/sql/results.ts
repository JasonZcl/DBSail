import type { Cell, Engine, Field, Grid } from '../model'
import { isBinary, isNumeric } from './statements'
import { compareDecimals, decimalKey, DecimalTotal } from '../decimal'
import { tr } from '../i18n'

export interface Snapshot {
  id: string
  label: string
  created: number
  engine: Engine
  connection: string
  grid: Grid
}
export const snapshotLimit = 4

// Keep only values and column metadata in memory. In particular, do not retain
// the SQL, connection credentials or database notices on a pinned result.
export function freezeResult(grid: Grid): Grid {
  let units = grid.fields.length * grid.rows.length * 6
  for (const row of grid.rows) {
    for (const v of row) if (typeof v === 'string') units += v.length
    if (units > 8_000_000) throw Error(tr('结果过大，请减少查询行数或列数后再固定'))
  }
  return {
    fields: grid.fields.map(({ name, type, binary }) => ({ name, type, binary })),
    rows: grid.rows.map((row) => row.slice()),
    affected: 0,
    more: grid.more,
  }
}
export const binaryField = (f: Field) => !!f.binary || isBinary(f.type)
const plain = (name: string, type = 'TEXT'): Field => ({ name, type })
const integer = (name: string) => plain(name, 'INTEGER')

// A SELECT can contain duplicate aliases (including an alias that already
// ends in a suffix). Use occurrence pairs to match, unique names to export.
export function uniqueNames(fields: Field[]) {
  const taken = new Set<string>()
  const next = new Map<string, number>()
  return fields.map((f, index) => {
    const base = f.name || 'column_' + (index + 1)
    let name = base,
      i = next.get(base) ?? 2
    while (taken.has(name)) name = base + '_' + i++
    next.set(base, i)
    taken.add(name)
    return name
  })
}
export function displayFields(fields: Field[]) {
  const names = uniqueNames(fields)
  return fields.map((f, i) => ({ ...f, name: names[i] }))
}
function asValue(v: Cell, numeric: boolean) {
  if (v === null) return null
  if (numeric) {
    const token = decimalKey(v)
    if (token !== undefined) return 'n' + token
  }
  return typeof v + ':' + String(v)
}
export interface AlignedField {
  field: Field
  before: number
  after: number
  numeric: boolean
}
export function alignResults(before: Grid, after: Grid, from?: Engine, to?: Engine) {
  const byName = new Map<string, number[]>()
  before.fields.forEach((f, i) => {
    const indexes = byName.get(f.name) ?? []
    indexes.push(i)
    byName.set(f.name, indexes)
  })
  const occurrences = new Map<string, number>()
  const common: AlignedField[] = []
  const ignored: string[] = []
  const used = new Set<number>()
  const current = displayFields(after.fields)
  after.fields.forEach((f, i) => {
    const n = occurrences.get(f.name) ?? 0
    occurrences.set(f.name, n + 1)
    const prev = byName.get(f.name)?.[n]
    if (prev !== undefined) used.add(prev)
    if (prev === undefined || binaryField(f) || binaryField(before.fields[prev])) {
      ignored.push(current[i].name)
      return
    }
    const numeric = isNumeric(f.type, to) && isNumeric(before.fields[prev].type, from)
    common.push({
      before: prev,
      after: i,
      numeric,
      field: plain(current[i].name, numeric ? 'NUMERIC' : f.type),
    })
  })
  displayFields(before.fields).forEach((f, i) => {
    if (!used.has(i)) ignored.push(f.name)
  })
  return { common, ignored }
}
type ChangeKind = 'added' | 'removed' | 'changed'
export interface Difference {
  kind: ChangeKind
  before?: Cell[]
  after?: Cell[]
  columns: number[]
}
export function compareResults(before: Grid, after: Grid, common: AlignedField[], keys: number[]) {
  if (!common.length) throw Error(tr('没有可比对的同名列，试试在 SQL 中设置相同的别名'))
  const counts = { added: 0, removed: 0, changed: 0, same: 0 }
  const changes: Difference[] = []
  function index(grid: Grid, side: 'before' | 'after') {
    const map = new Map<string | number, Cell[]>()
    grid.rows.forEach((row, i) => {
      const id = keys.length
        ? JSON.stringify(
            keys.map((k) => {
              const field = common[k]
              const v = row[field[side]]
              if (v == null) throw Error(tr('匹配列存在 NULL，请更换列或按行号比对'))
              return asValue(v, field.numeric)
            }),
          )
        : i
      if (map.has(id)) throw Error(tr('匹配值重复，请添加更多匹配列或按行号比对'))
      map.set(id, row)
    })
    return map
  }
  const left = index(before, 'before')
  const right = index(after, 'after')
  for (const [id, row] of left) {
    const current = right.get(id)
    if (!current) {
      counts.removed++
      changes.push({ kind: 'removed', before: row, columns: [] })
      continue
    }
    const columns: number[] = []
    common.forEach(({ before, after, numeric }, i) => {
      const x = row[before],
        y = current[after]
      if (x !== y && (!numeric || x === null || y === null || compareDecimals(x, y) !== 0)) columns.push(i)
    })
    if (columns.length) {
      counts.changed++
      changes.push({ kind: 'changed', before: row, after: current, columns })
    } else counts.same++
  }
  for (const [id, row] of right)
    if (!left.has(id)) {
      counts.added++
      changes.push({ kind: 'added', after: row, columns: [] })
    }
  return { counts, changes }
}
export function differenceGrid(common: AlignedField[], changes: Difference[], filter?: ChangeKind) {
  const fields = displayFields([
    integer(tr('差异编号')),
    plain(tr('变化')),
    plain(tr('变更列')),
    ...common.map((c) => c.field),
  ])
  const rows: Cell[][] = []
  const tones = new Map<Cell[], string>()
  const changed = new Map<Cell[], number[]>()
  changes.forEach((diff, i) => {
    if (filter && diff.kind !== filter) return
    const columns = diff.columns.map((k) => common[k].field.name).join(', ')
    for (const side of ['before', 'after'] as const) {
      const values = diff[side]
      if (!values) continue
      const status =
        diff.kind === 'added'
          ? tr('新增')
          : diff.kind === 'removed'
            ? tr('已移除')
            : side === 'before'
              ? tr('变更前')
              : tr('变更后')
      const row = [i + 1, status, columns, ...common.map((c) => values[c[side]])]
      rows.push(row)
      tones.set(row, side)
      if (diff.columns.length) changed.set(row, diff.columns)
    }
  })
  return {
    grid: { fields, rows, affected: 0, more: false },
    cellTone: (row: Cell[], col: number) =>
      col === 1 || changed.get(row)?.includes(col - 3) ? 'diff-' + tones.get(row) : '',
  }
}

export function numericField(grid: Grid, i: number, engine?: Engine) {
  const f = grid.fields[i]
  if (!f || binaryField(f)) return false
  if (isNumeric(f.type, engine)) return true
  return (
    grid.rows.some((r) => typeof r[i] === 'number') &&
    grid.rows.every((r) => r[i] === null || typeof r[i] === 'number')
  )
}
// Shared by grouped query results and mixed, possibly discontiguous grid selections.
// A malformed numeric token must never produce a plausible but partial sum.
export class ValueSummary {
  private total = new DecimalTotal()
  private distinct: Set<string> | undefined = new Set()
  private count = 0
  private numbers = 0
  private invalid = 0
  private min: Cell = null
  private max: Cell = null

  constructor(private distinctLimit = Infinity) {}

  add(v: Cell, numeric: boolean) {
    if (v === null) return
    this.count++
    if (this.distinct) {
      this.distinct.add(asValue(v, numeric)!)
      if (this.distinct.size > this.distinctLimit) this.distinct = undefined
    }
    if (!numeric) return
    this.numbers++
    if (!this.total.add(v)) {
      this.invalid++
      return
    }
    if (this.min === null || compareDecimals(v, this.min)! < 0) this.min = v
    if (this.max === null || compareDecimals(v, this.max)! > 0) this.max = v
  }

  result() {
    return {
      count: this.count,
      distinct: this.distinct?.size,
      numbers: this.numbers,
      invalid: this.invalid,
      sum: this.invalid ? null : this.total.value(),
      average: this.invalid ? null : this.total.value(true),
      min: this.invalid ? null : this.min,
      max: this.invalid ? null : this.max,
    }
  }
}

export function groupResult(grid: Grid, keys: number[], metric: number, engine?: Engine) {
  if ([...keys, metric].some((i) => !grid.fields[i] || binaryField(grid.fields[i])))
    throw Error(tr('选择非二进制列进行统计'))
  const numeric = numericField(grid, metric, engine)
  const labels = displayFields(grid.fields)
  const fields = displayFields([
    ...keys.map((k) => labels[k]),
    integer(tr('总行数')),
    integer(tr('非空数')),
    integer(tr('空值数')),
    integer(tr('去重数')),
    ...(numeric
      ? [tr('合计'), tr('平均值'), tr('最小值'), tr('最大值')].map((name) => plain(name, 'NUMERIC'))
      : []),
  ])
  const types = keys.map((k) => numericField(grid, k, engine))
  const groups = new Map<string, Cell[][]>()
  if (!keys.length) groups.set('[]', [])
  for (const row of grid.rows) {
    const key = JSON.stringify(keys.map((k, i) => asValue(row[k], types[i])))
    const members = groups.get(key) ?? []
    members.push(row)
    groups.set(key, members)
  }
  let incomplete = false
  const members = new Map<Cell[], Cell[][]>()
  const rows: Cell[][] = []
  for (const group of groups.values()) {
    const summary = new ValueSummary()
    for (const row of group) summary.add(row[metric], numeric)
    const stats = summary.result()
    if (stats.invalid) incomplete = true
    const values: Cell[] = [
      ...keys.map((i) => group[0][i]),
      group.length,
      stats.count,
      group.length - stats.count,
      stats.distinct!,
    ]
    if (numeric) values.push(stats.sum, stats.average, stats.min, stats.max)
    members.set(values, group)
    rows.push(values)
  }
  return { grid: { fields, rows, affected: 0, more: false }, members, incomplete, numeric }
}
