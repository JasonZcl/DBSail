import assert from 'node:assert/strict'
import test from 'node:test'
import {
  analyze,
  dialects,
  completionRelation,
  sqlReferences,
  resultSource,
} from '../../src/ui/query/analysis'
import { col, obj } from '../../src/server/drivers/base'
import { sampleQuery } from '../../src/shared/demo'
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
  assert.deepEqual(resultSource('SELECT * FROM "APP"."Mixed Name"', 'oracle', 'APP'), {
    name: 'Mixed Name',
    schema: 'APP',
  })
  assert.deepEqual(resultSource('SELECT * FROM `sail`.`向量 数据`', 'seekdb', 'sail'), {
    name: '向量 数据',
    schema: 'sail',
  })
  assert.deepEqual(resultSource('SELECT * FROM public.Orders ORDER BY id, name', 'postgres', 'public'), {
    name: 'orders',
    schema: 'public',
  })
  assert.deepEqual(resultSource('SELECT id FROM public.orders', 'postgres', 'reports'), {
    name: 'orders',
    schema: 'public',
  })
  assert.deepEqual(resultSource('SELECT * FROM "Sales / 月""度"."order.items"', 'postgres', 'reports'), {
    name: 'order.items',
    schema: 'Sales / 月"度',
  })
  assert.deepEqual(resultSource('SELECT * FROM orders', 'postgres', 'reports'), { name: 'orders' })
  for (const sql of [
    'SELECT * FROM a,b',
    'SELECT * FROM (SELECT * FROM b) x',
    'SELECT * FROM a JOIN b ON a.id=b.id',
    'SELECT * FROM a UNION SELECT * FROM b',
    'SELECT * FROM server.other_db.dbo.orders',
    'SELECT * FROM a; SELECT * FROM b',
  ])
    assert.equal(resultSource(sql, 'sqlserver', 'dbo'), undefined)
})

test('PostgreSQL navigation resolves the statement, schema, escaped identifier and alias under the cursor', () => {
  const pgReferences = (text: string, pos: number) => sqlReferences(text, pos, 'postgres')
  const text = `SELECT c.id FROM public.customers AS c; SELECT c.id FROM "Sales / 月""度"."order.items" c`
  for (const pos of [text.indexOf('c.id'), text.indexOf('customers'), text.indexOf('AS c') + 3]) {
    const { hit } = pgReferences(text, pos)
    assert.equal(hit?.name, 'customers')
    assert.equal(hit?.schema, 'public')
  }
  for (const pos of [text.lastIndexOf('c.id'), text.indexOf('order.items') + 2, text.length]) {
    const { hit } = pgReferences(text, pos)
    assert.equal(hit?.name, 'order.items')
    assert.equal(hit?.schema, 'Sales / 月"度')
  }
  const query = "SELECT 'from public.orders' FROM /* public.orders */ reports.orders"
  assert.equal(pgReferences(query, query.indexOf('public')).hit, undefined)
  assert.equal(pgReferences(query, query.lastIndexOf('orders')).hit?.schema, 'reports')
  const cte = 'WITH orders AS (SELECT 1) SELECT * FROM orders'
  assert.equal(pgReferences(cte, cte.length).hit, undefined)
  const ambiguous = 'SELECT t.id FROM reports.orders t JOIN public.orders t ON t.id=t.id'
  assert.equal(pgReferences(ambiguous, ambiguous.indexOf('t.id')).hit, undefined)
})
test('PostgreSQL column checks stay within the selected schema', () => {
  const selected = tables.map((t) => ({ ...t, schema: 'reports' }))
  assert.equal(analyze('SELECT o.amout FROM "reports"."orders" AS o', 'postgres', selected).length, 1)
  assert.deepEqual(analyze('SELECT o.other_field FROM "public"."orders" AS o', 'postgres', selected), [])
  assert.deepEqual(analyze('SELECT "amount" FROM "reports"."orders"', 'postgres', selected), [])
  assert.deepEqual(analyze('SELECT o.other_field FROM "Reports"."orders" AS o', 'postgres', selected), [])
})

test('Qualified F12 targets, aliases and SQL result destinations stay on the named database', () => {
  for (const engine of ['mysql', 'mariadb', 'tidb', 'oceanbase', 'seekdb', 'clickhouse'] as const) {
    const sql = 'SELECT c.id FROM `other``db`.`a.b` AS c; SELECT c.id FROM current_db.customers c'
    const hit = sqlReferences(sql, sql.indexOf('c.id'), engine).hit
    assert.equal(hit?.schema, 'other`db', engine)
    assert.equal(hit?.name, 'a.b', engine)
    assert.equal(sqlReferences(sql, sql.lastIndexOf('c.id'), engine).hit?.schema, 'current_db')
    assert.deepEqual(resultSource(sql.split(';')[0], engine, 'current_db'), {
      name: 'a.b',
      schema: 'other`db',
    })
    const nested = 'SELECT * FROM (SELECT * FROM elsewhere.customers) t'
    assert.equal(sqlReferences(nested, nested.indexOf('customers'), engine).hit, undefined)
  }
  for (const [engine, identifier, catalog, schema] of [
    ['sqlserver', '[Acme].[s]]ales].[Orders]', 'Acme', 's]ales'],
    ['duckdb', '"region.q1"."main"."Orders"', 'region.q1', 'main'],
  ] as const) {
    const sql = 'SELECT o.id FROM ' + identifier + ' AS o'
    const hit = sqlReferences(sql, sql.indexOf('o.id'), engine).hit
    assert.equal(hit?.catalog, catalog)
    assert.equal(hit?.schema, schema)
    assert.equal(hit?.name, 'Orders')
    assert.deepEqual(resultSource(sql, engine, 'other'), { name: 'Orders', schema: { catalog, schema } })
  }
  const simple = 'select t.id from sales.orders t'
  assert.equal(sqlReferences(simple, 7, 'oracle').hit?.schema, 'SALES')
  assert.equal(sqlReferences(simple, 7, 'cockroachdb').hit?.schema, 'sales')
  assert.deepEqual(resultSource('SELECT * FROM [s].[a]]b]', 'sqlserver', 'dbo'), { name: 'a]b', schema: 's' })
})

test('Only a qualified relation starts table completion, preserving delimiters, dialect casing, catalogs and nested SQL', () => {
  assert.deepEqual(completionRelation('select * from REPORTS.', 'postgres'), { name: '', schema: 'reports' })
  assert.deepEqual(completionRelation('select * from (select * from "Sales.a""1".', 'postgres'), {
    name: '',
    schema: 'Sales.a"1',
  })
  assert.deepEqual(completionRelation('UPDATE `reports.数据`.', 'mysql'), {
    name: '',
    schema: 'reports.数据',
  })
  assert.deepEqual(completionRelation('select * from a t join [Other].[ops].', 'sqlserver'), {
    name: '',
    catalog: 'Other',
    schema: 'ops',
  })
  assert.deepEqual(completionRelation('insert into payroll.', 'oracle'), { name: '', schema: 'PAYROLL' })
  assert.deepEqual(completionRelation('delete from "file"."schema".', 'duckdb'), {
    name: '',
    catalog: 'file',
    schema: 'schema',
  })
  for (const prefix of [
    'select 1.',
    "select 'from foo.",
    'select * from a t where t.',
    'select t.',
    'select * from a t on t.',
    'select 1 -- from bad.',
    '/* join b.',
    'select * from db.reports.',
  ]) {
    assert.equal(completionRelation(prefix, 'postgres'), undefined, prefix)
  }
})
