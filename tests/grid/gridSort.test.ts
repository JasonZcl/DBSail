import test from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../../src/server/validation'
import {
  engines,
  isNonSql,
  MAX_SORT_COLUMNS,
  sortColumns,
  type Browse,
  type Column,
  type Table,
} from '../../src/shared/model'
import { pageSql, quote } from '../../src/shared/sql/statements'
import { cycleSort, filterCells, type SortKey } from '../../src/ui/grid/gridLogic'

const column = (name: string, type: string, pk = false): Column => ({
  name,
  type,
  pk,
  default: null,
  generated: false,
  nullable: !pk,
  auto: false,
})
const table: Table = {
  name: 'daily totals',
  kind: 'table',
  columns: [
    column('account', 'INTEGER', true),
    column('seq', 'INTEGER', true),
    column('order', 'VARCHAR(40)'),
    column('value', 'DECIMAL(38,12)'),
  ],
  refs: [],
  indexes: [],
}
const keys = [
  { column: 'order', desc: false },
  { column: 'value', desc: true },
  { column: 'account', desc: true },
]
const view: Browse = { table: table.name, search: '', filters: [], sort: keys, offset: 5, size: 20 }

test('An ordinary header cycles one key, Shift cycles a secondary key without changing its priority', () => {
  const first = cycleSort([], 3, false)
  const two = cycleSort(first, 1, true)
  const desc = cycleSort(two, 3, true)
  assert.deepEqual(desc, [
    { index: 3, desc: true },
    { index: 1, desc: false },
  ])
  assert.deepEqual(cycleSort(desc, 3, true), [{ index: 1, desc: false }])
  assert.deepEqual(cycleSort(desc, 3, false), first)
  assert.deepEqual(cycleSort(cycleSort(first, 3, false), 3, false), [])
  assert.deepEqual(cycleSort(desc, 2, false), [{ index: 2, desc: false }])
  assert.equal(two[0].desc, false)
})

test('Single sort keys still work for numeric expressions without column metadata', () => {
  const rows = [[1.2], [-10], [1.12], [-2], [0]]
  const sorted = filterCells(rows, [{ name: 'value', type: '' }], '', [], { index: 0, desc: false })
  assert.deepEqual(sorted, [[-10], [-2], [0], [1.12], [1.2]])
})

test('Mixed expression results have a consistent numeric and text order regardless of input order', () => {
  const fields = [{ name: 'x', type: '' }]
  const key = { index: 0, desc: false }
  const sorted = (values: (string | number | null)[], type = '', desc = false) =>
    filterCells(
      values.map((v) => [v]),
      [{ name: 'x', type }],
      '',
      [],
      [{ ...key, desc }],
      'sqlite',
    ).flat()
  for (const items of [
    [1.2, '1.3', 1.12],
    [1.12, 1.2, '1.3'],
    ['1.3', 1.12, 1.2],
  ]) {
    assert.deepEqual(sorted(items), [1.12, 1.2, '1.3'])
    assert.deepEqual(sorted(items, '', true), ['1.3', 1.2, 1.12])
  }
  const mixed = ['1.3x', '1.12', 1.2, '0.5', null, 'n/a']
  assert.deepEqual(sorted(mixed, 'numeric'), [null, '0.5', '1.12', 1.2, '1.3x', 'n/a'])
  const rows = [[1.12], [1.2], [1.25]]
  assert.deepEqual(filterCells(rows, fields, '', [{ column: 'x', op: 'lt', value: '1.2' }]), [[1.12]])
  assert.deepEqual(filterCells(rows, fields, '', [{ column: 'x', op: 'eq', value: '1.20' }]), [[1.2]])
})

test('Local result sort uses column positions and preserves tie order, NULL and decimal precision', () => {
  const fields = [column('same', 'TEXT'), column('same', 'DECIMAL'), column('id', 'INT')]
  const rows = [
    ['b', null, 1],
    ['a', '9007199254740993.001', 2],
    ['a', '9007199254740993.01', 3],
    ['a', '9007199254740993.0100', 4],
    ['a', null, 5],
    ['b', '0', 6],
  ]
  const sorts: SortKey[] = [
    { index: 0, desc: false },
    { index: 1, desc: true },
  ]
  const ordered = filterCells(rows, fields, '', [], sorts)
  assert.deepEqual(
    ordered.map((r) => r[2]),
    [3, 4, 2, 5, 6, 1],
  )
  assert.deepEqual(
    filterCells(rows, fields, 'a', [], [...sorts, { index: 2, desc: true }]).map((r) => r[2]),
    [4, 3, 2, 5],
  )
  assert.deepEqual(
    rows.map((r) => r[2]),
    [1, 2, 3, 4, 5, 6],
  )
})

test('Paged and streamed SQL share key precedence and append only missing primary key parts across SQL engines', () => {
  for (const engine of engines.filter((e) => !isNonSql(e))) {
    const q = (s: string) => quote(engine, s)
    const ref = (s: string) =>
      (engine === 'oracle' || engine === 'sqlserver' ? q(table.name) + '.' : '') + q(s)
    const order =
      ' ORDER BY ' +
      [ref('order') + ' ASC', ref('value') + ' DESC', ref('account') + ' DESC', ref('seq')].join(', ')
    const sql = pageSql(engine, table, view)
    assert.ok(sql.sql.includes(order + ' '), engine + ' ' + sql.sql)
    assert.ok(sql.all(['seq']).endsWith(order), engine)
    assert.doesNotMatch(sql.count, /ORDER BY/)
    assert.deepEqual(sql.params, [])
    assert.ok(
      pageSql(engine, table, { ...view, sort: keys[0] })
        .all(['seq'])
        .endsWith(' ORDER BY ' + ref('order') + ' ASC, ' + ref('account') + ', ' + ref('seq')),
    )
  }
})

test('Browse accepts existing single-key clients, rejects malformed and repeated keys, and checks every sort expression', () => {
  const call = (sort: unknown) => validate('browse', { id: 'demo', ...view, sort })
  assert.deepEqual(sortColumns((call(keys[0]) as Browse).sort), [keys[0]])
  assert.deepEqual((call(keys) as Browse).sort, keys)
  assert.deepEqual(sortColumns(undefined), [])
  const tooMany = Array.from({ length: MAX_SORT_COLUMNS + 1 }, (_, i) => ({ column: 'v' + i, desc: false }))
  for (const bad of [[], tooMany, [keys[0], keys[0]], [keys[0], { column: 'account', desc: 1 }]])
    assert.throws(() => call(bad))
  for (const sort of [tooMany, [keys[0], keys[0]], [keys[0], { column: 'seq DESC', desc: false }]])
    assert.throws(() => pageSql('postgres', table, { ...view, sort }))
  const withValue = (type: string) => ({
    ...table,
    columns: [...table.columns.slice(0, -1), column('value', type)],
  })
  assert.throws(() => pageSql('oracle', withValue('CLOB'), view), /大字段/)
  assert.throws(() => pageSql('oceanbase', withValue('VECTOR(6)'), view), /向量/)
})
