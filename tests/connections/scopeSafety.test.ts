import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import {
  blankProfile,
  engines,
  canSwitchDatabase,
  hasSchemas,
  type ObjectQuery,
} from '../../src/shared/model'
import {
  targetId,
  targetScope,
  liveTarget,
  storedTarget,
  resolveTarget,
  sourceId,
  rebaseTarget,
} from '../../src/shared/connections/connectionScope'
import { alterSql, newColumn } from '../../src/shared/catalog/design'
import { tableName, scopeOf, insertScript } from '../../src/shared/sql/statements'
import { objectSearchSql } from '../../src/server/catalog/objectSearch'
import { searchCatalog } from '../../src/shared/catalog/objectSearch'
import { validate } from '../../src/server/validation'
import { workspace } from '../fixtures/liveWorkspace'

for (const engine of ['sqlite', 'duckdb'] as const) {
  test(
    engine +
      ' keeps metadata, reads, edits, index DDL and import on the stored table when a temp table shadows it',
    async (t) => {
      const { run, close } = workspace()
      t.after(close)
      const profile = await run('save', {
        profile: { ...blankProfile(engine), file: engine === 'duckdb' ? 'ds.duckdb' : 'ds.db' },
        create: true,
      })
      const id = profile.id
      await run('connect', { id })
      const sql = async (sql: string) => {
        const result = await run('execute', { id, sql, approved: true, maxRows: 50 })
        for (const r of result.results) assert.ifError(r.error)
        return result.results[0].rows
      }
      const table = 'customers'
      const read = () => run('browse', { id, table, search: '', filters: [], size: 50, offset: 0 })
      await sql('CREATE TABLE customers(id INTEGER PRIMARY KEY, stable_name VARCHAR(96))')
      await sql("INSERT INTO customers VALUES(72,'stable')")
      await sql('CREATE TEMPORARY TABLE customers(id INTEGER PRIMARY KEY,temp_name VARCHAR(96))')
      await sql("INSERT INTO customers VALUES(109,'temporary')")
      assert.deepEqual(await sql('SELECT * FROM customers'), [[109, 'temporary']])
      const catalog = await run('catalog', { id })
      const definition = catalog.tables.find((t) => t.name === table)!
      assert.deepEqual(
        definition.columns.map((c) => c.name),
        ['id', 'stable_name'],
      )
      assert.deepEqual(
        searchCatalog(catalog, { kind: 'column', term: 'STABLE_NAME', exact: true, limit: 12 }).items,
        [{ name: 'stable_name', table, schema: 'main', kind: 'column' }],
      )
      assert.deepEqual(
        searchCatalog(catalog, { kind: 'column', term: 'temp_', exact: false, limit: 12 }).items,
        [],
      )
      const scope = scopeOf(definition)
      const expected = engine === 'sqlite' ? '"main"."customers"' : '"ds"."main"."customers"'
      assert.equal(tableName(engine, table, scope), expected)
      assert.ok(insertScript(engine, table, ['id'], [[1]], scope).includes(expected))
      const ddl = await run('ddl', { id, table })
      assert.match(ddl, /stable_name/)
      assert.doesNotMatch(ddl, /temp_name/)
      const page = await read()
      assert.ok(page.sql.includes(expected))
      assert.deepEqual(page.rows, [[72, 'stable']])
      await run('transaction', { id, action: 'begin' })
      await run('apply', {
        id,
        table,
        changes: [{ action: 'update', original: page.rows[0], values: { stable_name: 'pending' } }],
      })
      assert.deepEqual((await read()).rows, [[72, 'pending']])
      await run('transaction', { id, action: 'rollback' })
      assert.deepEqual((await read()).rows, [[72, 'stable']])
      assert.equal(await run('import', { id, table, columns: ['id', 'stable_name'], rows: [[73, 'new']] }), 1)
      assert.deepEqual(await sql('SELECT * FROM ' + expected + ' ORDER BY id'), [
        [72, 'stable'],
        [73, 'new'],
      ])
      await sql(
        alterSql(engine, table, 'index', newColumn(engine), ['stable_name'], 'ix_customer', false, scope),
      )
      const refreshed = await run('catalog', { id })
      assert.deepEqual(
        refreshed.tables.find((t) => t.name === table)?.indexes.find((i) => i.name === 'ix_customer')
          ?.columns,
        ['stable_name'],
      )
      assert.deepEqual(await sql('SELECT * FROM customers'), [[109, 'temporary']])
    },
  )
}

test('All logical targets encode the engine, keep drafts pinned and never reinterpret an Oracle service or a file as a sibling', () => {
  for (const engine of engines) {
    const root = {
      ...blankProfile(engine),
      id: 'a-root',
      database: 'first',
      schema: hasSchemas(engine) ? 'entry' : '',
    }
    if (!canSwitchDatabase(engine)) {
      assert.equal(storedTarget(root), root.id)
      assert.ok(!targetScope('a-root~61~@' + engine))
      continue
    }
    const database = engine === 'oracle' || engine === 'duckdb' ? root.database : 'other_~/库 x'
    const schema = hasSchemas(engine) ? 'schema.空间' : ''
    const key = targetId(root, database, schema)
    assert.equal(sourceId(key), root.id)
    assert.equal(targetScope(key)?.database, database)
    assert.equal(targetScope(key)?.schema, schema)
    const p = resolveTarget(root, key)!
    assert.equal(p.engine, engine)
    assert.equal(p.schema, schema)
    assert.equal(storedTarget(p), key)
    assert.equal(liveTarget(root, storedTarget(root)), root.id)
    assert.equal(
      resolveTarget({ ...root, engine: engine === 'postgres' ? 'cockroachdb' : 'postgres' }, key),
      undefined,
    )
    const next = { ...root, database, schema }
    assert.equal(rebaseTarget(root, next, key), root.id)
    assert.equal(rebaseTarget(root, next, root.id), storedTarget(root))
    if (engine === 'oracle' || engine === 'duckdb')
      assert.equal(resolveTarget(root, targetId(root, 'foreign service', 'other')), undefined)
  }
  for (const invalid of [
    'x~61~@postgres',
    'x~61~61@mysql',
    'x~61~@oracle',
    'x~61~@mongodb@redis',
    'x~61~@unknown',
  ])
    assert.equal(targetScope(invalid), undefined)
})

test('Server object searches bind input and schema filters as data, validate limits and never interpolate user text', () => {
  const query: ObjectQuery = {
    term: "literal_!%' marker",
    exact: false,
    kind: 'all',
    limit: 16,
    schemas: ["tenant'1", 'other tenant'],
  }
  for (const e of [
    'postgres',
    'mysql',
    'mariadb',
    'oceanbase',
    'seekdb',
    'tidb',
    'cockroachdb',
    'clickhouse',
    'oracle',
    'sqlserver',
    'duckdb',
  ] as const) {
    const { sql, params } = objectSearchSql(e, "db'2", query)
    assert.doesNotMatch(sql, /marker|tenant|db'2/)
    assert.match(sql, /\b17\b/)
    assert.ok(params.some((p) => String(p).includes('marker')))
    assert.equal(params.includes("tenant'1"), hasSchemas(e))
  }
  const check = (overrides: Record<string, unknown>) =>
    validate('pgBrowse', { id: 'source', database: 'db', search: { ...query, ...overrides } })
  check({})
  for (const input of [
    { kind: 'code' },
    { limit: 0 },
    { limit: 301 },
    { term: ' ' },
    { schemas: [] },
    { empty: true },
  ])
    assert.throws(() => check(input))
})

test('DuckDB uses one writable file for several schema sessions, including dots, quotes, transactions and stream routing', async (t) => {
  const { run, close } = workspace()
  t.after(close)
  const p = await run('save', { profile: { ...blankProfile('duckdb'), file: 'store.duckdb' }, create: true })
  const id = p.id,
    database = p.database,
    schema = 'Sales.Q"1'
  const child = targetId(p, database, schema)
  const sql = async (id: string, sql: string) => {
    const out = await run('execute', { id, sql, approved: true, maxRows: 20 })
    for (const r of out.results) assert.ifError(r.error)
    return out.results.at(-1)!.rows
  }
  const table = 'customers'
  const read = async (id: string) =>
    (await run('browse', { id, table, offset: 0, size: 20, search: '', filters: [] })).rows
  const start = await run('connect', { id })
  assert.equal(start.catalog, 'store')
  await sql(id, 'CREATE SCHEMA "Sales.Q""1"')
  await sql(id, 'CREATE TABLE customers(id INTEGER PRIMARY KEY, surname VARCHAR)')
  await sql(id, "INSERT INTO customers VALUES(71,'main')")
  await sql(id, 'CREATE TABLE "Sales.Q""1".customers(id INTEGER PRIMARY KEY, remote_name VARCHAR)')
  await sql(id, 'CREATE VIEW "Sales.Q""1".latest AS SELECT id FROM "Sales.Q""1".customers')
  await sql(id, `INSERT INTO "Sales.Q""1".customers VALUES(72,'remote')`)
  await run('catalog', { id })
  const meta = await run('pgBrowse', { id, database, schema })
  const views = await run('viewUsage', { id: child, table })
  assert.deepEqual(
    views.items.map((v) => v.name),
    ['latest'],
  )
  assert.match(views.items[0].sql!, /customers/)
  assert.deepEqual((await run('viewUsage', { id, table })).items, [])
  assert.deepEqual(
    meta.directory.schemaStats.find((s) => s.name === schema),
    { name: schema, tables: 1, views: 1 },
  )
  assert.equal(meta.catalog!.tables.find((t) => t.name === table)?.columns[1].name, 'remote_name')
  assert.deepEqual(await sql(id, 'SELECT current_schema()'), [['main']])
  await assert.rejects(run('pgBrowse', { id, database: 'other.duckdb', schema }))
  await assert.rejects(run('connect', { id: targetId(p, 'other.duckdb', schema) }))
  await run('transaction', { id, action: 'begin' })
  await sql(id, "UPDATE customers SET surname='pending' WHERE id=71")
  const { matches } = await run('pgBrowse', {
    id,
    database,
    search: { term: 'remote', kind: 'column', exact: false, limit: 10 },
  })
  assert.deepEqual(matches?.items, [{ name: 'remote_name', schema, table, kind: 'column' }])
  assert.equal((await run('connect', { id: child })).schema, schema)
  assert.deepEqual(await sql(child, 'SELECT current_schema()'), [[schema]])
  const [a, b] = await Promise.all([read(id), read(child)])
  assert.deepEqual(a, [[71, 'pending']])
  assert.deepEqual(b, [[72, 'remote']])
  const interrupted = assert.rejects(
    run('execute', {
      id: child,
      sql: 'SELECT sum(sin(i)) FROM range(1000000000) t(i)',
      maxRows: 1,
      timeout: 10,
    }),
    /取消|cancel/i,
  )
  await delay(150)
  await run('cancel', { id: child })
  await interrupted
  assert.deepEqual(await read(id), [[71, 'pending']])
  assert.deepEqual(await read(child), [[72, 'remote']])
  await run('transaction', { id: child, action: 'begin' })
  await sql(child, "UPDATE customers SET remote_name='saved' WHERE id=72")
  await assert.rejects(run('disconnect', { id: child }), /事务|transaction/i)
  await run('transaction', { id: child, action: 'commit' })
  await run('transaction', { id, action: 'rollback' })
  assert.deepEqual(await read(id), [[71, 'main']])
  assert.deepEqual(await read(child), [[72, 'saved']])
  assert.equal(
    await run('transfer', {
      source: id,
      target: child,
      table,
      destination: table,
      limit: 20,
      expected: 1,
      mapping: [
        { from: 'id', to: 'id' },
        { from: 'surname', to: 'remote_name' },
      ],
    }),
    1,
  )
  assert.deepEqual(await sql(child, 'SELECT * FROM customers ORDER BY id'), [
    [71, 'main'],
    [72, 'saved'],
  ])
  await run('disconnect', { id: child })
  assert.deepEqual(await read(id), [[71, 'main']])
  await run('connect', { id: child })
  await run('disconnect', { id })
  await assert.rejects(read(child))
  await run('connect', { id: child })
  await assert.rejects(run('backup', { id }), /断开|disconnect/i)
  await run('disconnect', { id })
  assert.ok(await run('backup', { id }))
  assert.equal((await run('init', undefined)).profiles.filter((r) => r.engine === 'duckdb').length, 1)
})

test('SQLite keeps healthy objects and DDL available when views lose a dependency or form a cycle', async (t) => {
  const { run, close } = workspace()
  t.after(close)
  const { id } = await run('save', {
    profile: { ...blankProfile('sqlite'), file: 'view-test.sqlite' },
    create: true,
  })
  await run('connect', { id })
  const sql = async (sql: string) => {
    const res = await run('execute', { id, sql, approved: true, maxRows: 10 })
    for (const part of res.results) assert.ifError(part.error)
  }
  await sql(
    'CREATE TABLE healthy(id INT);INSERT INTO healthy VALUES (109);CREATE VIEW active AS SELECT * FROM healthy',
  )
  await sql(
    'CREATE VIEW lost AS SELECT * FROM missing; CREATE VIEW nested AS SELECT * FROM lost; CREATE VIEW recursive_view AS SELECT * FROM recursive_view',
  )
  await run('disconnect', { id })
  const catalog = await run('connect', { id })
  const read = (table: string) => run('browse', { id, table, search: '', filters: [], size: 50, offset: 0 })
  assert.deepEqual((await read('healthy')).rows, [[109]])
  assert.deepEqual((await read('active')).rows, [[109]])
  for (const name of ['lost', 'nested', 'recursive_view']) {
    const view = catalog.tables.find((x) => x.name === name)
    assert.ok(view?.columnError)
    assert.match(await run('ddl', { id, table: name }), new RegExp('CREATE VIEW ' + name))
    await assert.rejects(read(name), /missing|circular/i)
  }
  await sql('CREATE TABLE missing(id INTEGER);INSERT INTO missing VALUES (72)')
  const fixed = await run('catalog', { id })
  const views = await run('viewUsage', { id, table: 'healthy' })
  assert.equal(views.mode, 'sql')
  assert.ok(views.items.some((item) => item.name === 'active' && item.sql?.includes('healthy')))
  assert.throws(() => validate('viewUsage', { id, table: 'healthy', database: 'other' }))
  assert.throws(() => validate('viewUsage', { id, table: 'null\0byte' }))
  assert.equal(fixed.tables.find((x) => x.name === 'lost')?.columnError, undefined)
  assert.deepEqual((await read('nested')).rows, [[72]])
  assert.deepEqual((await read('active')).rows, [[109]])
})
