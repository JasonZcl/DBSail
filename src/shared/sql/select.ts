import { tr } from '../i18n'
import type { Column, Engine, Operator, Table } from '../model'
import {
  scopeOf,
  lobCompare,
  checkVectorFilter,
  isVector,
  vectorText,
  columnValue,
  asCell,
  findColumn,
  isBinary,
  isNumeric,
  literal,
  quote,
  textMatch,
  tableName,
  limitSelect,
} from './statements'
import { relations } from './joins'

export type Join = {
  source: number
  table: string
  pairs: { column: string; target: string }[]
  kind: 'LEFT' | 'INNER'
}
export const functions = {
  get ''() {
    return tr('原值')
  },
  get COUNT() {
    return tr('计数')
  },
  get SUM() {
    return tr('合计')
  },
  get AVG() {
    return tr('平均')
  },
  get MAX() {
    return tr('最大')
  },
  get MIN() {
    return tr('最小')
  },
}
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
  checkVectorFilter(e, c.type, f.op)
  if (f.op === 'isnull') return key + ' IS NULL'
  if (f.op === 'notnull') return key + ' IS NOT NULL'
  if (f.op === 'starts' || f.op === 'contains') {
    return textMatch(e, key, f.value, f.op === 'starts', (v) => literal(e, v), c.type)
  }
  const operator = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }[f.op]
  if (!operator) throw new Error(tr('请选择有效的筛选条件'))
  const param = /^:[a-z_]\w{0,79}$/i.test(f.value)
  const value = param ? f.value : columnValue(e, c.type, asCell(c, f.value, e))
  const operand = param || isNumeric(c.type, e) ? String(value) : literal(e, value)
  if (e === 'oracle' && /^n?clob\b/i.test(c.type)) {
    if (f.op !== 'eq' && f.op !== 'ne') throw new Error(tr('Oracle 大文本列支持相等、不等、包含或开头筛选。'))
    return lobCompare(key, c.type, operand) + ' ' + operator + ' 0'
  }
  return key + ' ' + operator + ' ' + operand
}
export function queryText(e: Engine, tables: Table[], spec: SelectSpec) {
  const names = [spec.table, ...spec.joins.map((j) => j.table)]
  const selected = names.map((n) => {
    const t = tables.find((t) => t.name === n)
    if (!t) throw new Error(tr('请先选表'))
    return t
  })
  if (!Number.isSafeInteger(spec.limit) || spec.limit < 1 || spec.limit > 50000)
    throw new Error(tr('返回行数须在 1 到 50,000 之间'))
  const alias = (i: number) => 't' + (i + 1)
  const q = (name: string) => quote(e, name)
  const ref = (f: FieldRef) => {
    if (!selected[f.at]) throw new Error(tr('未找到关联表'))
    const c = findColumn(selected[f.at], f.column)
    return alias(f.at) + '.' + q(c.name)
  }
  const from = (i: number) =>
    tableName(e, selected[i].name, scopeOf(selected[i])) + (e === 'oracle' ? ' ' : ' AS ') + alias(i)
  const expr = spec.selection.map((item) => {
    if (item.at === -1 && item.fn === 'COUNT') return 'COUNT(*) AS ' + q('row_count')
    const key = ref(item)
    const column = findColumn(selected[item.at], item.column)
    if (isVector(e, column.type)) {
      if (item.order && !item.fn) throw new Error(tr('向量列不能直接排序。请按距离函数排序。'))
      if (item.fn && item.fn !== 'COUNT') throw new Error(tr('向量列仅支持计数汇总'))
      if (!item.fn) return vectorText(key) + ' AS ' + q(column.name)
    }
    if (!item.fn) return key
    if (!Object.hasOwn(functions, item.fn)) throw new Error(tr('未知的汇总方式'))
    if (isBinary(column.type) || ((item.fn === 'SUM' || item.fn === 'AVG') && !isNumeric(column.type, e)))
      throw new Error(item.column + tr(' 不支持此汇总方式'))
    return item.fn + '(' + key + ') AS ' + q(item.fn.toLowerCase() + '_' + item.column)
  })
  if (!expr.length && selected[0].columns.some((c) => isVector(e, c.type))) {
    for (const c of selected[0].columns) {
      const key = 't1.' + q(c.name)
      expr.push(isVector(e, c.type) ? vectorText(key) + ' AS ' + q(c.name) : key)
    }
  }
  const lines = [
    'SELECT ' + (spec.distinct ? 'DISTINCT ' : '') + (expr.length ? expr.join(',\n       ') : 't1.*'),
    'FROM ' + from(0),
  ]
  spec.joins.forEach((j, i) => {
    if (!j.pairs.length || j.source > i || !['LEFT', 'INNER'].includes(j.kind))
      throw new Error(tr('请完善关联条件'))
    const on = j.pairs
      .map((p) => ref({ at: j.source, column: p.column }) + ' = ' + ref({ at: i + 1, column: p.target }))
      .join(' AND ')
    lines.push(j.kind + ' JOIN ' + from(i + 1) + ' ON ' + on)
  })
  if (spec.filters.length) {
    const filters = spec.filters.map((f) => filterSql(e, f, findColumn(selected[f.at], f.column), ref(f)))
    lines.push('WHERE ' + filters.join(spec.mode === 'OR' ? '\n   OR ' : '\n  AND '))
  }
  if (spec.selection.some((p) => p.fn)) {
    const group = spec.selection.flatMap((p, i) =>
      !p.fn ? [e === 'sqlserver' || e === 'oracle' ? ref(p) : String(i + 1)] : [],
    )
    if (group.length) lines.push('GROUP BY ' + group.join(', '))
  }
  const sorting = spec.selection.flatMap((p, i) =>
    p.order ? [String(i + 1) + (p.order === 'DESC' ? ' DESC' : ' ASC')] : [],
  )
  if (sorting.length) lines.push('ORDER BY ' + sorting.join(', '))
  return limitSelect(e, lines.join('\n'), spec.limit, '\n') + ';'
}
