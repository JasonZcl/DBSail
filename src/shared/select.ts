import type { Column, Engine, Operator, Table } from './model'
import { asCell, findColumn, isBinary, isMysql, isNumeric, literal, quote } from './sql'
import { relations } from './joins'

export type Join = {
  source: number
  table: string
  pairs: { column: string; target: string }[]
  kind: 'LEFT' | 'INNER'
}
export const functions = { '': '原值', COUNT: '计数', SUM: '合计', AVG: '平均', MAX: '最大', MIN: '最小' }
export type FieldRef = { at: number; column: string }
export type Picked = FieldRef & { fn: keyof typeof functions; order: '' | 'ASC' | 'DESC' }
export type Criterion = FieldRef & { op: Operator; value: string }
export type SelectSpec = {
  table: string
  joins: Join[]
  selection: Picked[]
  filters: Criterion[]
  mode: 'AND' | 'OR'
  limit: number
  distinct: boolean
}
export function blankSelection(table: string): SelectSpec {
  return { table, joins: [], selection: [], filters: [], mode: 'AND', limit: 100, distinct: false }
}
export function relatedTables(tables: Table[], names: string[]) {
  const choices: Join[] = []
  for (const link of relations(tables)) {
    const from = names.indexOf(link.from),
      to = names.indexOf(link.to)
    if (from !== -1 && to === -1)
      choices.push({ source: from, table: link.to, kind: 'LEFT', pairs: link.pairs })
    if (to !== -1 && from === -1)
      choices.push({
        source: to,
        table: link.from,
        kind: 'LEFT',
        pairs: link.pairs.map((p) => ({ column: p.target, target: p.column })),
      })
  }
  return choices
}
function filterSql(e: Engine, f: Criterion, c: Column, key: string) {
  if (f.op === 'isnull') return key + ' IS NULL'
  if (f.op === 'notnull') return key + ' IS NOT NULL'
  if (f.op === 'starts' || f.op === 'contains') {
    const type = isMysql(e) ? 'CHAR' : 'TEXT'
    const search = (f.op === 'starts' ? '' : '%') + f.value.replace(/[!%_]/g, (s) => '!' + s) + '%'
    return `LOWER(CAST(${key} AS ${type})) LIKE LOWER(${literal(e, search)}) ESCAPE '!'`
  }
  const operator = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }[f.op]
  if (!operator) throw new Error('请选择有效的筛选条件')
  const param = /^:[a-z_]\w{0,79}$/i.test(f.value)
  const value = param ? f.value : asCell(c, f.value)
  return key + ' ' + operator + ' ' + (param || isNumeric(c.type) ? String(value) : literal(e, value))
}
export function queryText(e: Engine, tables: Table[], spec: SelectSpec) {
  const names = [spec.table, ...spec.joins.map((j) => j.table)]
  const selected = names.map((n) => {
    const t = tables.find((t) => t.name === n)
    if (!t) throw new Error('请先选表')
    return t
  })
  if (!Number.isSafeInteger(spec.limit) || spec.limit < 1 || spec.limit > 50000)
    throw new Error('返回行数须在 1 到 50,000 之间')
  const alias = (i: number) => 't' + (i + 1)
  const q = (name: string) => quote(e, name)
  const ref = (f: FieldRef) => {
    if (!selected[f.at]) throw new Error('未找到关联表')
    const c = findColumn(selected[f.at], f.column)
    return alias(f.at) + '.' + q(c.name)
  }
  const expr = spec.selection.map((item) => {
    if (item.at === -1 && item.fn === 'COUNT') return 'COUNT(*) AS ' + q('row_count')
    const key = ref(item)
    if (!item.fn) return key
    if (!Object.hasOwn(functions, item.fn)) throw new Error('未知的汇总方式')
    const column = findColumn(selected[item.at], item.column)
    if (isBinary(column.type) || ((item.fn === 'SUM' || item.fn === 'AVG') && !isNumeric(column.type)))
      throw new Error(item.column + ' 不支持此汇总方式')
    return item.fn + '(' + key + ') AS ' + q(item.fn.toLowerCase() + '_' + item.column)
  })
  const lines = [
    'SELECT ' + (spec.distinct ? 'DISTINCT ' : '') + (expr.length ? expr.join(',\n       ') : 't1.*'),
    'FROM ' + q(spec.table) + ' AS t1',
  ]
  spec.joins.forEach((j, i) => {
    if (!j.pairs.length || j.source > i || !['LEFT', 'INNER'].includes(j.kind))
      throw new Error('请完善关联条件')
    const on = j.pairs
      .map((p) => ref({ at: j.source, column: p.column }) + ' = ' + ref({ at: i + 1, column: p.target }))
      .join(' AND ')
    lines.push(j.kind + ' JOIN ' + q(j.table) + ' AS ' + alias(i + 1) + ' ON ' + on)
  })
  if (spec.filters.length) {
    const filters = spec.filters.map((f) => filterSql(e, f, findColumn(selected[f.at], f.column), ref(f)))
    lines.push('WHERE ' + filters.join(spec.mode === 'OR' ? '\n   OR ' : '\n  AND '))
  }
  if (spec.selection.some((p) => p.fn)) {
    const group = spec.selection.flatMap((p, i) => (!p.fn ? [String(i + 1)] : []))
    if (group.length) lines.push('GROUP BY ' + group.join(', '))
  }
  const sorting = spec.selection.flatMap((p, i) =>
    p.order ? [String(i + 1) + (p.order === 'DESC' ? ' DESC' : ' ASC')] : [],
  )
  if (sorting.length) lines.push('ORDER BY ' + sorting.join(', '))
  lines.push('LIMIT ' + spec.limit + ';')
  return lines.join('\n')
}
