// Only called by the private Docker fixture in relational.mjs.
// Neither credentials nor a database address are read from the user's environment.
import assert from 'node:assert/strict'
import { targetId, sourceId } from '../../../src/shared/connections/connectionScope.ts'
import { workspace } from '../../../tests/fixtures/liveWorkspace.ts'
import { viewUsages } from '../../../src/ui/catalog/usageScan.ts'

export async function verifyMySQL(input, admin) {
  const { engine } = input.profile
  const database = 'sail_other',
    table = 'scope_customers'
  admin(`CREATE DATABASE sail_other;
   GRANT ALL ON sail_other.* TO 'analyst'@'%';
   CREATE TABLE sail_lab.scope_customers(id INT PRIMARY KEY,local_name VARCHAR(64));
   INSERT INTO sail_lab.scope_customers VALUES (71,'local');
   CREATE TABLE sail_other.scope_customers(id INT PRIMARY KEY,remote_name VARCHAR(64));
   INSERT INTO sail_other.scope_customers VALUES (72,'remote');
   CREATE VIEW sail_other.latest AS SELECT id FROM sail_other.scope_customers;
   CREATE TABLE sail_other.wildcards(\`q_!%x\` INT, qax INT);
   CREATE DATABASE sail_hidden;`)
  const { run, svc, close } = workspace()
  try {
    const root = await run('save', input)
    const id = root.id
    const child = targetId(root, database)
    const sql = async (id, sql) => {
      const res = await run('execute', { id, sql, approved: true, maxRows: 30 })
      assert.ifError(res.results[0]?.error)
      return res.results[0].rows
    }
    const count = () =>
      Number(admin("SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE USER='analyst'"))
    const read = (id) => run('browse', { id, table, search: '', filters: [], offset: 0, size: 50 })
    const location = (id) => sql(id, 'SELECT DATABASE(), CONNECTION_ID()')
    const catalog = await run('connect', { id })
    const initial = await read(id)
    assert.deepEqual(initial.rows, [[71, 'local']])
    const review = () =>
      run('reviewRows', { id, table, layout: initial.editLayout, keys: [[['id', 72]], [['id', 71]]] })
    assert.deepEqual(await review(), [null, [71, 'local']])
    assert.equal(catalog.tables.find((t) => t.name === table).schema, 'sail_lab')
    // A concurrent case-only edit must not be lost, even under a
    // case-insensitive collation. The previous INSERT must roll back too.
    admin("UPDATE sail_lab.scope_customers SET local_name='LOCAL' WHERE id=71")
    const batch = {
      id,
      table,
      layout: initial.editLayout,
      changes: [
        { action: 'insert', values: { id: 72, local_name: 'never persisted' } },
        { action: 'update', original: initial.rows[0], values: { local_name: 'stale' } },
      ],
    }
    const error = await svc.request('apply', batch)
    assert.equal(error.code, 'ROW_CONFLICT', error.error)
    assert.equal(error.changeIndex, 1)
    assert.deepEqual(await review(), [null, [71, 'LOCAL']])
    admin("UPDATE sail_lab.scope_customers SET local_name='local' WHERE id=71")
    console.log('PASS', engine, 'case-only conflict, batch rollback and original-key order')
    // An invalid view stays in TABLES but vanishes from COLUMNS. Preserve
    // its definition and keep the healthy table usable through the repair.
    admin(
      'CREATE TABLE sail_lab.anchor_data(id INT); CREATE VIEW sail_lab.lost_view AS SELECT * FROM sail_lab.anchor_data; DROP TABLE sail_lab.anchor_data',
    )
    const damaged = await run('catalog', { id })
    assert.ok(damaged.tables.find((t) => t.name === 'lost_view')?.columnError)
    assert.match(await run('ddl', { id, table: 'lost_view' }), /anchor_data/)
    const view = () => run('browse', { id, table: 'lost_view', search: '', filters: [], offset: 0, size: 50 })
    await assert.rejects(view(), /lost_view/)
    assert.deepEqual((await read(id)).rows, [[71, 'local']])
    admin('CREATE TABLE sail_lab.anchor_data(id INT); INSERT INTO sail_lab.anchor_data VALUES (78)')
    const repaired = await run('catalog', { id })
    assert.ok(!repaired.tables.find((t) => t.name === 'lost_view')?.columnError)
    assert.deepEqual((await view()).rows, [[78]])
    admin('DROP VIEW sail_lab.lost_view; DROP TABLE sail_lab.anchor_data')
    await run('catalog', { id })
    console.log('PASS', engine, 'unresolved view, definition, healthy table and repair')
    const home = await location(id)
    const search = async (term, kind = 'all', exact = true, limit = 100) => {
      const reply = await run('pgBrowse', { id, database, search: { term, kind, exact, limit } })
      assert.equal(reply.catalog, undefined)
      return reply.matches
    }
    assert.deepEqual((await search('REMOTE_NAME')).items, [
      { kind: 'column', name: 'remote_name', table, schema: '' },
    ])
    assert.equal((await search('local_name')).items.length, 0)
    assert.deepEqual(
      (await search('late', 'view', false)).items.map((h) => h.table),
      ['latest'],
    )
    assert.deepEqual(
      (await search('_!%', 'column', false)).items.map((h) => h.name),
      ['q_!%x'],
    )
    assert.equal((await search('id', 'column', true, 1)).more, true)
    assert.equal((await search('id', 'table')).items.length, 0)
    const refs = await run('viewUsage', { id: child, table })
    assert.equal(refs.mode, engine === 'mysql' ? 'catalog' : 'sql')
    assert.equal(refs.partial, false)
    assert.deepEqual(
      refs.items.map((x) => x.name),
      ['latest'],
    )
    if (engine === 'mariadb') assert.match(refs.items[0].sql, /scope_customers/)
    admin('CREATE VIEW sail_other.recap AS SELECT id FROM sail_other.latest')
    const nested = await run('viewUsage', { id: child, table, trace: true })
    assert.equal(nested.partial, false)
    if (engine === 'mysql')
      assert.deepEqual(
        nested.items.map((x) => x.path.map((v) => v.name)),
        [['latest'], ['latest', 'recap']],
      )
    else assert.match(nested.items.find((x) => x.name === 'recap').sql, /latest/)
    const observed = await viewUsages(
      { ...root, id: child, database },
      { name: table },
      nested,
      new Set(['latest', 'recap']),
      () => false,
    )
    assert.deepEqual(
      observed.matches.map((path) => path.map((v) => v.name)),
      [['latest'], ['latest', 'recap']],
    )
    assert.equal(observed.partial, false)
    admin('DROP VIEW sail_other.recap')
    assert.deepEqual((await run('viewUsage', { id, table })).items, [])
    const branch = await run('pgBrowse', { id, database })
    assert.deepEqual(
      branch.catalog.tables.find((t) => t.name === table).columns.map((c) => c.name),
      ['id', 'remote_name'],
    )
    assert.equal(branch.catalog.database, database)
    assert.ok(!branch.directory.databases.includes('sail_hidden'))
    await assert.rejects(run('pgBrowse', { id, database: 'sail_hidden' }))
    await assert.rejects(run('pgBrowse', { id, database, schema: 'unused' }))
    assert.deepEqual(await location(id), home)
    assert.equal(count(), 1, 'metadata reads must reuse the idle session')
    const sibling = await run('sibling', {
      id,
      database,
      schema: '',
      name: 'must not persist',
      remember: true,
    })
    assert.equal(sibling.id, child)
    assert.equal(sourceId(sibling.id), id)
    assert.equal((await run('init')).profiles.filter((p) => p.engine === engine).length, 1)
    console.log(
      'PASS',
      engine,
      'one source and one connection during introspection, filters, wildcard escaping, search limits',
    )
    await run('transaction', { id, action: 'begin' })
    await sql(id, "UPDATE scope_customers SET local_name='pending' WHERE id=71")
    await search('remote_name')
    assert.equal(count(), 2, 'never run metadata in the user transaction')
    await run('connect', { id: child })
    assert.equal(count(), 2, 'the metadata session should be promoted')
    assert.equal((await location(child))[0][0], database)
    assert.deepEqual((await read(child)).rows, [[72, 'remote']])
    assert.deepEqual((await read(id)).rows, [[71, 'pending']])
    assert.deepEqual(await location(id), home)
    await run('transaction', { id, action: 'rollback' })
    assert.deepEqual((await read(id)).rows, [[71, 'local']])
    const transfer = {
      source: id,
      target: child,
      table,
      destination: table,
      limit: 10,
      expected: 1,
      mapping: [
        { from: 'id', to: 'id' },
        { from: 'local_name', to: 'remote_name' },
      ],
    }
    assert.equal(await run('transfer', transfer), 1)
    assert.equal(admin('SELECT remote_name FROM sail_other.scope_customers WHERE id=71'), 'local')
    await sql(child, 'DELETE FROM scope_customers WHERE id=71')
    console.log('PASS', engine, 'pending edits, rollback, cross-database copy and SQL target isolation')
    await sql(id, 'CREATE TEMPORARY TABLE scope_customers(id INT PRIMARY KEY, local_name VARCHAR(64))')
    await sql(id, "INSERT INTO scope_customers VALUES(109,'shadow')")
    assert.deepEqual(await sql(id, 'SELECT * FROM sail_lab.scope_customers'), [[109, 'shadow']])
    const blocked = /同名临时表|temporary table/i
    await assert.rejects(read(id), blocked)
    await assert.rejects(review(), blocked)
    await assert.rejects(run('ddl', { id, table }), blocked)
    await assert.rejects(run('findValue', { id, table, text: 'shadow' }), blocked)
    await assert.rejects(
      run('apply', { id, table, changes: [{ action: 'insert', values: { id: 120, local_name: 'write' } }] }),
      blocked,
    )
    await assert.rejects(run('import', { id, table, columns: ['id'], rows: [[121]] }), blocked)
    await assert.rejects(run('transfer', transfer), blocked)
    await assert.rejects(
      run('transfer', { ...transfer, source: child, target: id, mapping: [{ from: 'id', to: 'id' }] }),
      blocked,
    )
    await assert.rejects(
      run('execute', {
        id,
        sql: 'ALTER TABLE scope_customers ADD data2 INT',
        approved: true,
        object: table,
        maxRows: 30,
      }),
      blocked,
    )
    assert.deepEqual(await sql(id, 'SELECT * FROM scope_customers'), [[109, 'shadow']])
    assert.deepEqual((await read(child)).rows, [[72, 'remote']])
    await sql(id, 'DROP TEMPORARY TABLE scope_customers')
    assert.deepEqual((await read(id)).rows, [[71, 'local']])
    await run('disconnect', { id })
    assert.equal(count(), 0)
    console.log(
      'PASS',
      engine,
      'temporary namesakes block grid, DDL, search, apply, import, both copy directions and table designer',
    )
  } finally {
    await close()
  }
}
