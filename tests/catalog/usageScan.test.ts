import assert from 'node:assert/strict'
import test from 'node:test'
import { referencedTables, referenceLimit } from '../../src/ui/query/analysis'
import { viewPaths, maxViewDepth, maxDependents } from '../../src/shared/catalog/viewPaths'
import { matchesTable, searchUsages, viewUsages, usageLimit } from '../../src/ui/catalog/usageScan'
import { blankProfile } from '../../src/shared/model'
import { targetId, resolveTarget } from '../../src/shared/connections/connectionScope'

test('Reference scanner isolates SQL tokens, nested queries, joins, CTE names and escaped identifiers', () => {
  const query = `-- FROM orders
WITH orders AS (SELECT * FROM sales.orders), other AS (SELECT * FROM orders)
SELECT 'FROM accounts' FROM orders JOIN other ON 1=1
WHERE EXISTS (SELECT id FROM "Live"."Order""Items");
UPDATE reports.orders SET amount=1;
INSERT INTO archive.orders(id) SELECT id FROM customers;
SELECT extract(epoch FROM created_at) FROM a,b;`
  const sites = referencedTables(query, 'postgres')
  assert.deepEqual(
    sites.map((x) => query.slice(x.from, x.to)),
    ['sales.orders', '"Live"."Order""Items"', 'reports.orders', 'archive.orders', 'customers', 'a', 'b'],
  )
  assert.equal(sites[1].name, 'Order"Items')
  assert.equal(
    referencedTables('SELECT * FROM db.t /* join x */ WHERE id IN (SELECT id FROM u)', 'mysql').length,
    2,
  )
  assert.deepEqual(referencedTables('SELECT * FROM t(1)', 'postgres'), [])
})
test('Usage results retain origin and offset and never attribute unqualified objects to a different schema, catalog or connection', async () => {
  const p = { ...blankProfile('postgres'), id: 'id', database: 'warehouse' }
  const other = resolveTarget(p, targetId(p, p.database, 'other'))!
  const elsewhere = resolveTarget(p, targetId(p, 'elsewhere', 'public'))!
  const table = { name: 'customers' }
  const sql = '-- FROM customers\nSELECT * FROM other.customers;\nSELECT * FROM customers;'
  const docs = [p, other, elsewhere, { ...other, id: 'foreign' }].map((profile, i) => ({
    title: String(i),
    profile,
    sql,
  }))
  const res = await searchUsages(other, table, docs, () => false)
  assert.deepEqual(
    res?.matches.map((r) => [r.doc.title, r.line, r.text]),
    [
      ['0', 2, 'other.customers'],
      ['1', 2, 'other.customers'],
      ['1', 3, 'customers'],
    ],
  )
  assert.equal(await searchUsages(p, table, docs, () => true), undefined)
  const huge = await searchUsages(
    p,
    table,
    [
      { ...docs[0], sql: ' '.repeat(referenceLimit + 1) },
      { ...docs[0], sql: 'SELECT * FROM customers;'.repeat(usageLimit + 1) },
    ],
    () => false,
  )
  assert.equal(huge?.matches.length, usageLimit)
  assert.ok(huge?.more)
  assert.equal(huge?.skipped, 1)
  const mysql = { ...blankProfile('mysql'), id: 'sql', database: 'origin' }
  const peer = resolveTarget(mysql, targetId(mysql, 'peer'))!
  assert.ok(matchesTable(peer, table, mysql, { name: 'customers', schema: 'peer' }))
  assert.ok(!matchesTable(peer, table, mysql, { name: 'customers' }))
  const duck = { ...blankProfile('duckdb'), id: 'duck' }
  assert.ok(
    !matchesTable(duck, { ...table, catalog: 'storage' }, duck, {
      name: 'customers',
      schema: 'main',
      catalog: 'temp',
    }),
  )
})

test('View usage distinguishes catalog links, CTEs, cross-schema names and incomplete definitions', async () => {
  const target = { ...blankProfile('sqlite'), id: 's' }
  const table = { name: 'customers' }
  const known = new Set(['ok', 'local', 'nested', 'huge', 'constant'])
  const evidence = [
    {
      name: 'ok',
      sql: 'CREATE VIEW ok AS SELECT a.id FROM main.customers a JOIN main.customers b ON a.id=b.id',
    },
    { name: 'local', sql: 'CREATE VIEW local AS WITH customers AS (SELECT 1 AS id) SELECT * FROM customers' },
    { name: 'nested', sql: 'CREATE VIEW nested AS SELECT * FROM ok' },
    { name: 'constant', sql: "CREATE VIEW constant AS SELECT 'from customers' AS demo" },
    { name: 'huge', sql: ' '.repeat(referenceLimit + 1) },
  ]
  const result = await viewUsages(
    target,
    table,
    { mode: 'sql', partial: false, items: evidence },
    known,
    () => false,
  )
  const ok = { schema: 'main', name: 'ok' }
  assert.deepEqual(result, {
    mode: 'sql',
    partial: true,
    matches: [[ok], [ok, { schema: 'main', name: 'nested' }]],
  })
  assert.deepEqual(
    await viewUsages(
      target,
      table,
      { mode: 'catalog', partial: false, items: [{ name: 'ok' }, { name: 'gone' }] },
      known,
      () => false,
    ),
    { mode: 'catalog', partial: true, matches: [[ok]] },
  )
  const remote = { ...blankProfile('mariadb'), id: 'm', database: 'sail' }
  const match = await viewUsages(
    remote,
    table,
    {
      mode: 'sql',
      partial: false,
      items: [
        { name: 'one', sql: 'select `sail`.`customers`.`id` from `sail`.`customers`' },
        { name: 'two', sql: 'select * from `other`.`customers`' },
      ],
    },
    new Set(['one', 'two']),
    () => false,
  )
  assert.deepEqual(match, { mode: 'sql', partial: false, matches: [[{ schema: '', name: 'one' }]] })
  assert.equal(
    await viewUsages(target, table, { mode: 'sql', partial: false, items: evidence }, known, () => true),
    undefined,
  )
})

test('View paths keep schema identity, stop at cycles, select shortest paths, and report depth and breadth limits', async () => {
  const v = (name: string, schema = 'main') => ({ name, schema })
  const root = v('sales')
  const edges = [
    [root, v('a')],
    [root, v('a', 'other')],
    [root, v('direct')],
    [v('a'), v('b')],
    [v('a'), v('direct')],
    [v('a', 'other'), v('b')],
    [v('b'), root],
    [v('b'), v('a')],
  ]
  const result = await viewPaths(root, async (sources) => ({
    edges: edges
      .filter(([a]) => sources.some((s) => s.name === a.name && s.schema === a.schema))
      .map(([from, to]) => ({ from, to })),
  }))
  assert.deepEqual(result, {
    partial: false,
    paths: [[v('a')], [v('a', 'other')], [v('direct')], [v('a'), v('b')]],
  })
  const deep = await viewPaths(v('0'), async ([from]) => ({
    edges: [{ from, to: v(String(Number(from.name) + 1)) }],
  }))
  assert.equal(deep.paths.length, maxViewDepth)
  assert.equal(deep.partial, true)
  const wide = await viewPaths(root, async () => ({
    edges: Array.from({ length: maxDependents + 1 }, (_, i) => ({ from: root, to: v('v' + i) })),
  }))
  assert.equal(wide.paths.length, maxDependents)
  assert.equal(wide.partial, true)
})
