import assert from 'node:assert/strict'
import test from 'node:test'
import { analyze, dialects, resultSource } from '../src/ui/analysis'
import { col, obj } from '../src/server/drivers/base'
import { sampleQuery } from '../src/shared/demo'
const tables = [
  {
    ...obj('orders', 'table'),
    columns: ['id', 'order_no', 'customer_id', 'amount', 'status', 'channel', 'created_at'].map((n) =>
      col(n, 'TEXT'),
    ),
  },
  { ...obj('customers', 'table'), columns: ['id', 'name', 'city'].map((n) => col(n, 'TEXT')) },
]
test('Editor checks scoped tables and columns and suggests close matches', () => {
  assert.equal(analyze(sampleQuery, 'sqlite', tables).length, 0)
  const list = analyze('SELECT o.amout FROM orders AS o; SELECT * FROM ordres', 'postgres', tables)
  assert.equal(list.length, 2)
  assert.ok(list[0].actions?.[0].name.includes('amount'))
  assert.ok(list[1].actions?.[0].name.includes('orders'))
  assert.equal(analyze('SELECT non_existing_column FROM orders', 'mysql', tables).length, 1)
})
test('No warnings for nested aliases, CTEs, schema names, comments or freshly created tables', () => {
  for (const sql of [
    'WITH totals AS (SELECT sum(amount) AS n FROM orders) SELECT n FROM totals',
    'SELECT sub.x FROM (SELECT 1 AS x) sub',
    'SELECT o.amount FROM reporting.order_archive AS o',
    'CREATE TABLE temp1(a integer);SELECT a FROM temp1;',
    "SELECT 'orders.customer' AS x FROM orders -- JOIN missing",
    'SELECT amount AS value FROM orders o JOIN customers c ON o.customer_id=c.id',
  ])
    assert.deepEqual(analyze(sql, 'postgres', tables), [])
})

test('Additional dialects keep common SQL keywords, column diagnostics and dialect syntax', () => {
  for (const e of [
    'tidb',
    'duckdb',
    'cockroachdb',
    'clickhouse',
    'oracle',
    'sqlserver',
    'oceanbase',
    'seekdb',
  ] as const) {
    const tree = dialects[e].language.parser.parse('SELECT id FROM orders')
    assert.equal(tree.topNode.firstChild?.firstChild?.name, 'Keyword', e)
    assert.equal(
      analyze('SELECT amout FROM orders', e, tables)[0].actions?.[0].name,
      e === 'oracle' ? '替换为 "amount"' : '替换为 amount',
    )
    assert.deepEqual(analyze('SELECT o.amount FROM orders AS o', e, tables), [])
  }
  for (const [e, keyword] of [
    ['clickhouse', 'PREWHERE'],
    ['duckdb', 'QUALIFY'],
  ] as const)
    assert.equal(dialects[e].language.parser.parse(keyword).topNode.firstChild?.firstChild?.name, 'Keyword')
})
test('Oracle quoted identifiers and SQL Server qualified aliases use the selected schema', () => {
  const selected = tables.map((t) => ({ ...t, schema: 'sales' }))
  assert.deepEqual(analyze("SELECT q'[foo;:bar]' FROM dual", 'oracle', selected), [])
  assert.deepEqual(analyze('SELECT table_name FROM all_tables', 'oracle', selected), [])
  assert.equal(analyze('SELECT o."amout" FROM "orders" o', 'oracle', selected).length, 1)
  assert.deepEqual(analyze('SELECT [o].[amount] FROM [sales].[orders] AS [o]', 'sqlserver', selected), [])
  assert.equal(analyze('SELECT [o].[amout] FROM [sales].[orders] AS [o]', 'sqlserver', selected).length, 1)
  assert.deepEqual(analyze('SELECT [o].[alt] FROM [other].[orders] AS [o]', 'sqlserver', selected), [])
})

test('Result exports preserve quoted object names, schema and identifier case without guessing ambiguous destinations', () => {
  assert.deepEqual(
    resultSource("SELECT 'from wrong' AS test FROM /* note */ [sales].[订单 明细] AS o", 'sqlserver', 'dbo'),
    { name: '订单 明细', schema: 'sales' },
  )
  assert.deepEqual(resultSource('SELECT * FROM orders', 'sqlserver', 'sales'), { name: 'orders' })
  assert.deepEqual(resultSource('SELECT * FROM orders', 'oracle', 'APP'), { name: 'ORDERS' })
  assert.deepEqual(resultSource('SELECT * FROM "APP"."Mixed Name"', 'oracle', 'APP'), { name: 'Mixed Name' })
  assert.deepEqual(resultSource('SELECT * FROM `sail`.`向量 数据`', 'seekdb', 'sail'), { name: '向量 数据' })
  assert.deepEqual(resultSource('SELECT * FROM public.Orders ORDER BY id, name', 'postgres', 'public'), {
    name: 'orders',
  })
  for (const sql of [
    'SELECT * FROM a,b',
    'SELECT * FROM (SELECT * FROM b) x',
    'SELECT * FROM a JOIN b ON a.id=b.id',
    'SELECT * FROM a UNION SELECT * FROM b',
    'SELECT * FROM other_db.dbo.orders',
    'SELECT * FROM [s].[a]]b]',
    'SELECT * FROM a; SELECT * FROM b',
  ])
    assert.equal(resultSource(sql, 'sqlserver', 'dbo'), undefined)
})
