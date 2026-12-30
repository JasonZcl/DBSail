import assert from 'node:assert/strict'
import { cluster } from './postgres.mjs'
import { fixture } from '../lifecycle.mjs'
import { blankProfile } from '../../../src/shared/model.ts'
import { targetId, storedTarget } from '../../../src/shared/connections/connectionScope.ts'
import { Service } from '../../../src/server/service.ts'
import { spawnNode } from '../../../src/server/bridge.ts'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
async function verifyPostgres({ port, password, sql }) {
  console.log('Testing PostgreSQL', sql('SHOW server_version'))
  const { path: root, dispose } = fixture('work', 'e2e-postgres-service-')
  const svc = new Service({
    mode: 'local',
    root,
    shared: join(root, 'shared'),
    spawn: spawnNode,
    user: 'tester',
  })
  const page = {}
  const call = async (method, arg, owner = page) => {
    const r = await svc.request(method, arg, owner)
    if (!r.ok) throw Error(method + ' ' + r.code + ' ' + r.error)
    if (r.connection) {
      if (r.ticket) owner[r.connection] = r.ticket
      else delete owner[r.connection]
    }
    return r.data
  }
  const pids = (dbname) =>
    sql(
      "SELECT pid FROM pg_stat_activity WHERE application_name='DBSail' AND datname='" +
        dbname +
        "' ORDER BY pid",
    )
  try {
    const p = await call('save', {
      profile: { ...blankProfile('postgres'), port: Number(port), user: 'analyst', name: 'Local lab' },
      password,
    })
    const id = p.id
    const original = readFileSync(join(root, 'connections.json'), 'utf8')
    assert.equal(original.includes(password), false)
    const rootDir = await call('connect', { id })
    assert.equal(rootDir.tables.length, 0)
    assert.deepEqual(rootDir.directory.databases, ['accounts', 'archived', 'postgres', 'warehouse'])
    assert.equal(pids('accounts'), '')
    const find = (database, term, options = {}) =>
      call('searchObjects', {
        id,
        database,
        search: { kind: 'all', term, exact: false, limit: 15, ...options },
      })
    const customers = await find('warehouse', 'CUSTOMERS', { exact: true })
    assert.deepEqual(
      customers.items.map((h) => h.schema),
      ['public', 'reports'],
    )
    assert.deepEqual((await find('warehouse', 'customers', { schemas: ['reports'] })).items, [
      { schema: 'reports', table: 'customers', kind: 'table', name: 'customers' },
    ])
    assert.equal((await find('warehouse', 'hidden')).items.length, 0)
    assert.equal((await find('warehouse', 'data_', { kind: 'table', limit: 2 })).more, true)
    const tables = []
    for (const offset of [0, 10, 20]) {
      const part = await find('warehouse', 'Id', {
        kind: 'column',
        owner: 'DATA_',
        schemas: ['reports'],
        offset,
        limit: 10,
      })
      assert.equal(part.more, offset < 20)
      assert.ok(part.items.every((h) => h.schema === 'reports' && h.name === 'id'))
      tables.push(...part.items.map((h) => h.table))
    }
    assert.deepEqual(tables.sort(), Array.from({ length: 27 }, (_, i) => 'data_' + i).sort())
    assert.equal((await find('warehouse', 'id', { kind: 'column', owner: 'data%' })).items.length, 0)
    assert.equal((await find('warehouse', 'data%')).items.length, 0)
    assert.equal((await find('warehouse', 'totals', { kind: 'view' })).items.length, 1)
    assert.equal((await find('archived', 'id', { kind: 'column' })).items[0].schema, 'Archive Data')
    console.log(
      'PASS metadata search in unopened databases, permissions, literal characters, view and result limits',
    )
    const alias = await svc.request('connect', { id: storedTarget(p) }, page)
    assert.equal(alias.code, 'DISCONNECTED')
    assert.match(pids('postgres'), /^\d+$/)
    const legacy = await call('sibling', {
      id,
      database: 'accounts',
      schema: 'public',
      name: 'ignored',
      remember: false,
    })
    assert.equal(legacy.id, targetId(p, 'accounts', 'public'))
    assert.equal(legacy.hasPassword, true)
    assert.equal(readFileSync(join(root, 'connections.json'), 'utf8'), original)
    console.log('PASS no duplicate default session or saved connection from a legacy switch')
    const first = await call('pgBrowse', { id, database: 'accounts', auto: true })
    assert.equal(first.catalog.tables[0].name, 'customers')
    const pid = pids('accounts')
    assert.match(pid, /^\d+$/)
    const acct = targetId(p, 'accounts', 'public')
    await call('connect', { id: acct })
    assert.equal(pids('accounts'), pid)
    console.log('PASS single source lazy discovery and promotion, unchanged PID')
    const rows = async (key) => {
      const v = await call('execute', {
        id: key,
        sql: 'SELECT current_database(),current_schema(),id FROM customers',
        maxRows: 10,
      })
      assert.ifError(v.results[0].error)
      return v.results[0].rows
    }
    assert.deepEqual(await rows(acct), [['accounts', 'public', 71]])
    await call('pgBrowse', { id, database: 'warehouse', schema: 'public' })
    const wpid = pids('warehouse')
    const publicId = targetId(p, 'warehouse', 'public')
    const reports = targetId(p, 'warehouse', 'reports')
    const duplicate = await call('pgBrowse', { id, database: 'warehouse', schema: 'public' })
    assert.deepEqual(
      duplicate.catalog.tables.map((t) => t.name),
      ['customers'],
    )
    await call('connect', { id: publicId })
    const stats = await call('pgBrowse', { id, database: 'warehouse', schema: 'reports' })
    assert.deepEqual(await call('viewUsage', { id: reports, table: 'customers' }), {
      mode: 'catalog',
      items: [{ name: 'latest' }, { name: 'totals' }],
      partial: false,
    })
    assert.deepEqual((await call('viewUsage', { id: publicId, table: 'customers' })).items, [])
    assert.deepEqual((await call('viewUsage', { id: reports, table: "'quoted" })).items, [])
    console.log('PASS direct view and materialized view links, same names in another schema excluded')
    sql(`\\connect warehouse
      CREATE SCHEMA "Retail.Shop" AUTHORIZATION analyst;
      CREATE VIEW "Retail.Shop".latest AS SELECT * FROM reports.latest;
      CREATE VIEW "Retail.Shop".also_direct AS SELECT a.id FROM reports.customers a JOIN reports.latest b USING(id);
      CREATE MATERIALIZED VIEW "Retail.Shop"."Cash.月" AS SELECT count(*) AS n FROM "Retail.Shop".latest WITH NO DATA;
      CREATE VIEW internal.restricted AS SELECT * FROM reports.latest;
      CREATE VIEW "Retail.Shop".barrier AS SELECT * FROM internal.restricted;
      CREATE VIEW "Retail.Shop".from_public AS SELECT * FROM public.customers;`)
    const traced = (id, schemas) => call('viewUsage', { id, table: 'customers', trace: true, schemas })
    const graph = await traced(reports)
    assert.equal(graph.mode, 'catalog')
    assert.equal(graph.partial, false)
    assert.equal(graph.items.length, 5)
    assert.deepEqual(graph.items.find((x) => x.name === 'Cash.月')?.path, [
      { schema: 'reports', name: 'latest' },
      { schema: 'Retail.Shop', name: 'latest' },
      { schema: 'Retail.Shop', name: 'Cash.月', materialized: true },
    ])
    assert.equal(graph.items.filter((x) => x.name === 'latest').length, 2)
    assert.equal(graph.items.find((x) => x.name === 'also_direct').path.length, 1)
    assert.ok(!JSON.stringify(graph).includes('restricted'))
    assert.ok(!JSON.stringify(graph).includes('barrier'))
    assert.deepEqual(
      (await traced(publicId)).items.map((x) => x.name),
      ['from_public'],
    )
    const selected = await traced(reports, ['reports'])
    assert.deepEqual(
      selected.items.map((x) => x.name),
      ['latest', 'totals'],
    )
    assert.ok(!JSON.stringify(selected).includes('Retail.Shop'))
    await assert.rejects(() => traced(reports, ['public']))
    sql(`\\connect warehouse
      DROP SCHEMA "Retail.Shop" CASCADE;
      DROP VIEW internal.restricted;`)
    console.log('PASS view paths across schemas, same names, shortest path, hidden and restricted schemas')
    assert.equal(stats.catalog.tables.length, 32)
    assert.equal(pids('warehouse'), wpid)
    assert.deepEqual(await rows(publicId), [['warehouse', 'public', 72]])
    await call('connect', { id: reports })
    assert.deepEqual(await rows(reports), [['warehouse', 'reports', 73]])
    assert.deepEqual(await rows(publicId), [['warehouse', 'public', 72]])
    const ddl = (table) => call('ddl', { id: reports, table })
    assert.match(await ddl('latest'), /^CREATE VIEW "reports"\."latest"/)
    assert.match(await ddl('totals'), /^CREATE MATERIALIZED VIEW "reports"\."totals"[\s\S]*WITH NO DATA;$/)
    const refreshed = await call('execute', {
      id: reports,
      sql: 'REFRESH MATERIALIZED VIEW reports.totals',
      approved: true,
      maxRows: 10,
    })
    assert.ifError(refreshed.results[0]?.error)
    assert.equal(refreshed.schemaChanged, true)
    await call('catalog', { id: reports })
    assert.doesNotMatch(await ddl('totals'), /WITH NO DATA/)
    console.log('PASS materialized view DDL and refresh status')
    const runSQL = async (id, text) => {
      const reply = await call('execute', { id, sql: text, maxRows: 20, approved: true })
      assert.ok(reply.results.length)
      for (const result of reply.results) assert.ifError(result.error)
      return reply.results.at(-1).rows
    }
    await runSQL(
      reports,
      `CREATE TABLE reports.sort_case (
      id int primary key, region text, amount numeric(38,18));
      INSERT INTO reports.sort_case VALUES (4,'a',1),(2,'a',1),(5,'b',3),
        (3,'a',9007199254740993.000000000000000001),(1,'a',9007199254740993.000000000000000000)`,
    )
    await call('catalog', { id: reports })
    const ordered = {
      id: reports,
      table: 'sort_case',
      search: '',
      filters: [],
      size: 2,
      sort: [
        { column: 'region', desc: false },
        { column: 'amount', desc: true },
      ],
    }
    const ids = []
    for (const offset of [0, 2, 4]) {
      const part = await call('browse', { ...ordered, offset })
      assert.equal(part.count, 5)
      ids.push(...part.rows.map((row) => row[0]))
      if (!offset) assert.equal(part.rows[0][2], '9007199254740993.000000000000000001')
    }
    assert.deepEqual(ids, [3, 1, 2, 4, 5])
    {
      const initialAmounts = await call('browse', { ...ordered, offset: 0 })
      const layout = initialAmounts.editLayout
      const review = async (...ids) =>
        call('reviewRows', { id: reports, table: 'sort_case', layout, keys: ids.map((id) => [['id', id]]) })
      assert.deepEqual((await review(3))[0], [3, 'a', '9007199254740993.000000000000000001'])
      sql("\\connect warehouse\nUPDATE reports.sort_case SET region='east' WHERE id=3;")
      const pending = {
        id: reports,
        table: 'sort_case',
        layout,
        changes: [
          { action: 'update', original: initialAmounts.rows[1], values: { region: 'b' } },
          { action: 'update', original: initialAmounts.rows[0], values: { amount: '0.000000000000000001' } },
        ],
      }
      const conflict = await svc.request('apply', pending, page)
      assert.equal(conflict.code, 'ROW_CONFLICT', conflict.error)
      assert.equal(conflict.changeIndex, 1)
      const live = (await review(3))[0]
      assert.deepEqual(live, [3, 'east', '9007199254740993.000000000000000001'])
      assert.deepEqual(await review(3, 9876, 1), [live, null, initialAmounts.rows[1]])
      pending.changes[1].original = live
      assert.equal(await call('apply', pending), 2)
      assert.deepEqual((await review(3))[0], [3, 'east', '0.000000000000000001'])
      console.log('PASS PostgreSQL row conflict, atomic rollback, exact numeric values and explicit retry')
    }
    await runSQL(reports, 'DROP TABLE reports.sort_case')
    await call('catalog', { id: reports })
    console.log('PASS PostgreSQL multi-column paging, exact decimal order and primary key ties')
    const browse = () =>
      call('browse', { id: reports, table: 'customers', search: '', offset: 0, size: 10, filters: [] })
    await runSQL(
      reports,
      'CREATE TEMP TABLE customers(id int primary key); INSERT INTO pg_temp.customers VALUES (109)',
    )
    assert.deepEqual((await browse()).rows, [[73]])
    assert.match((await browse()).sql, /"reports"\."customers"/)
    await call('transaction', { id: reports, action: 'begin' })
    await call('apply', {
      id: reports,
      table: 'customers',
      changes: [{ action: 'update', original: [73], values: { id: 99 } }],
    })
    assert.deepEqual((await browse()).rows, [[99]])
    const reviewCustomer = async (id) =>
      (
        await call('reviewRows', {
          id: reports,
          table: 'customers',
          layout: customerLayout,
          keys: [[['id', id]]],
        })
      )[0]
    const customerLayout = (await browse()).editLayout
    assert.deepEqual(await reviewCustomer(99), [99])
    assert.equal(await reviewCustomer(109), null)
    const inTx = await find('warehouse', 'id', {
      kind: 'column',
      owner: 'customers',
      exact: true,
      schemas: ['reports'],
    })
    assert.deepEqual(inTx.items, [{ schema: 'reports', table: 'customers', name: 'id', kind: 'column' }])
    assert.deepEqual((await browse()).rows, [[99]])
    assert.deepEqual(await runSQL(reports, 'SELECT id FROM pg_temp.customers'), [[109]])
    await call('transaction', { id: reports, action: 'rollback' })
    assert.deepEqual((await browse()).rows, [[73]])
    assert.deepEqual(await reviewCustomer(73), [73])
    assert.equal(await reviewCustomer(99), null)
    await call('import', { id: reports, table: 'customers', columns: ['id'], rows: [[100]] })
    assert.deepEqual(await runSQL(reports, 'SELECT id FROM reports.customers ORDER BY id'), [[73], [100]])
    assert.deepEqual(await runSQL(reports, 'SELECT id FROM pg_temp.customers'), [[109]])
    await runSQL(reports, 'DELETE FROM reports.customers WHERE id=100; DROP TABLE pg_temp.customers')
    for (const text of [
      'RESET search_path',
      'RESET ALL',
      'DISCARD ALL',
      "SET SCHEMA 'public'",
      'SET "search_path" TO public',
    ]) {
      assert.equal(
        (await svc.request('execute', { id: reports, sql: text, approved: true, maxRows: 8 }, page)).ok,
        false,
      )
    }
    assert.deepEqual(
      await runSQL(
        reports,
        "SELECT pg_catalog.set_config('search_path','public',false); SELECT current_schema(), id FROM customers",
      ),
      [['reports', 73]],
    )
    console.log('PASS schema-qualified reads, edits, rollback and import with a shadowing temporary table')
    const comparison = await call('compareRows', {
      source: acct,
      table: 'customers',
      target: reports,
      destination: 'customers',
    })
    assert.deepEqual(comparison.count, { source: 1, target: 1, insert: 1, update: 0, onlyTarget: 1, same: 0 })
    const history = await call('history')
    assert.ok(history.some((h) => h.profile === reports && h.name.includes('warehouse / reports')))
    assert.ok(history.some((h) => h.profile === acct && h.name.includes('accounts / public')))
    await call('saveScript', {
      name: 'Recent customers',
      profileId: reports,
      sql: 'SELECT id FROM customers',
      shared: false,
    })
    assert.equal((await call('library'))[0].profileId, reports)
    console.log('PASS cross-database comparison, scoped history and private script target')
    assert.equal((await call('init')).profiles.length, 2)
    assert.equal(readFileSync(join(root, 'connections.json'), 'utf8'), original)
    console.log('PASS identical names and no config file or search path changes')
    await call('transaction', { id: reports, action: 'begin' })
    assert.equal((await svc.request('disconnect', { id: reports }, page)).ok, false)
    const clash = await svc.request('disconnect', { id }, {})
    assert.equal(clash.code, 'TX_BUSY')
    assert.equal((await svc.request('remove', { id }, {})).code, 'TX_BUSY')
    await runSQL(reports, 'CREATE TABLE reports.pending_schema_change(draft_field int)')
    assert.deepEqual(await runSQL(reports, 'SELECT draft_field FROM reports.pending_schema_change'), [])
    const draft = await find('warehouse', 'draft_field', { kind: 'column', exact: true })
    assert.deepEqual(draft, { items: [], more: false })
    const duringTx = await call('pgBrowse', { id, database: 'warehouse', schema: 'public' })
    assert.equal(duringTx.catalog.tables[0].name, 'customers')
    const reject = await svc.request('save', { profile: { ...p, name: 'changed' } }, {})
    assert.equal(reject.code, 'TX_BUSY')
    assert.deepEqual(await rows(reports), [['warehouse', 'reports', 73]])
    await call('transaction', { id: reports, action: 'rollback' })
    assert.deepEqual(await runSQL(reports, "SELECT to_regclass('reports.pending_schema_change')"), [[null]])
    console.log('PASS column searches preserve pending writes and never expose uncommitted DDL')
    await call('pgBrowse', { id, database: 'archived', auto: true })
    const changed = await svc.request('pgBrowse', { id, database: 'archived', host: 'remote.test' }, {})
    assert.equal(changed.ok, false)
    const forb = await svc.request('save', { profile: { ...p, id: acct, name: 'do not store' } }, {})
    assert.equal(forb.ok, false)
    await call('disconnect', { id })
    for (
      let i = 0;
      i < 50 && sql("SELECT count(*) FROM pg_stat_activity WHERE usename='analyst'") !== '0';
      i++
    )
      await pause(75)
    assert.equal(sql("SELECT count(*) FROM pg_stat_activity WHERE usename='analyst'"), '0')
    assert.equal(
      (await svc.request('execute', { id: reports, sql: 'SELECT 1', maxRows: 1 }, page)).code,
      'DISCONNECTED',
    )
    await call('connect', { id: acct })
    assert.deepEqual(await rows(acct), [['accounts', 'public', 71]])
    // All connections and backend IDs here belong to this disposable cluster.
    const end = async (db) => {
      const pid = pids(db)
      assert.match(pid, /^\d+$/)
      assert.equal(sql('SELECT pg_terminate_backend(' + pid + ')'), 't')
      for (let i = 0; i < 50 && pids(db) === pid; i++) await pause(50)
      assert.notEqual(pids(db), pid)
    }
    await call('pgBrowse', { id, database: 'warehouse', auto: true })
    await end('warehouse')
    await call('pgBrowse', { id, database: 'warehouse', schema: 'public' })
    await end('warehouse')
    await call('connect', { id: reports })
    assert.deepEqual(await rows(reports), [['warehouse', 'reports', 73]])
    await end('warehouse')
    const lost = await svc.request(
      'execute',
      { id: reports, sql: 'INSERT INTO reports.customers VALUES (202)', maxRows: 1, approved: true },
      page,
    )
    assert.equal(lost.code, 'DISCONNECTED')
    assert.equal(pids('warehouse'), '')
    await call('connect', { id: reports })
    assert.deepEqual(await rows(reports), [['warehouse', 'reports', 73]])
    console.log('PASS stale metadata readers replaced, lost SQL session detected with no replay')
    const metadata = () => call('pgBrowse', { id, database: 'warehouse', schema: 'reports' })
    const [, written] = await Promise.all([
      metadata(),
      runSQL(reports, 'INSERT INTO reports.customers VALUES (205) RETURNING id'),
    ])
    assert.deepEqual(written, [[205]])
    await runSQL(reports, 'DELETE FROM reports.customers WHERE id=205')
    await Promise.all([metadata(), call('transaction', { id: reports, action: 'begin' })])
    assert.equal((await svc.request('disconnect', { id: reports }, page)).ok, false)
    assert.deepEqual(await rows(reports), [['warehouse', 'reports', 73]])
    await call('transaction', { id: reports, action: 'rollback' })
    const [, cancelled] = await Promise.all([
      metadata(),
      svc.request(
        'execute',
        { id: reports, sql: 'INSERT INTO reports.customers VALUES (206)', maxRows: 10, approved: true },
        page,
      ),
      call('cancel', { id: reports }),
    ])
    assert.equal(cancelled.ok, false)
    assert.match(cancelled.error, /取消|cancel/i)
    assert.deepEqual(await rows(reports), [['warehouse', 'reports', 73]])
    const archive = targetId(p, 'archived', 'Archive Data')
    const archiveOps = [
      () => call('pgBrowse', { id, database: 'archived', auto: true }),
      () => call('connect', { id: archive }),
    ]
    for (const ops of [archiveOps, [...archiveOps].reverse()]) {
      await Promise.all(ops.map((start) => start()))
      assert.match(pids('archived'), /^\d+$/)
      await call('disconnect', { id: archive })
      for (let i = 0; i < 50 && pids('archived'); i++) await pause(50)
      assert.equal(pids('archived'), '')
    }
    await call('pgBrowse', { id, database: 'archived', auto: true })
    assert.match(pids('archived'), /^\d+$/)
    sql('REVOKE CONNECT ON DATABASE archived FROM PUBLIC;')
    const revoked = await svc.request('connect', { id: archive }, page)
    assert.equal(revoked.ok, false)
    assert.match(revoked.error, /无权连接/)
    sql('GRANT CONNECT ON DATABASE archived TO PUBLIC;')
    const brief = await find('archived', 'summary')
    assert.equal(brief.items[0].name, 'summary')
    assert.equal(Object.hasOwn(brief, 'directory'), false)
    sql('REVOKE CONNECT ON DATABASE archived FROM PUBLIC;')
    await assert.rejects(find('archived', 'summary'), /无权连接/)
    sql('GRANT CONNECT ON DATABASE archived TO PUBLIC;')
    assert.equal((await find('archived', 'summary')).items.length, 1)
    console.log('PASS metadata-only searches recheck CONNECT and recover on renewed permissions')
    console.log('PASS revoked CONNECT on an idle metadata session blocks activation')
    await end('accounts')
    const dead = await svc.request('pgBrowse', { id, database: 'accounts', schema: 'public' }, page)
    assert.equal(dead.code, 'DISCONNECTED')
    assert.equal(dead.connection, acct)
    assert.deepEqual(await rows(reports), [['warehouse', 'reports', 73]])
    console.log(
      'PASS single worker for overlapping open and expand, SQL exactly once, BEGIN and cancel during catalog reads',
    )
    const old = (await svc.request('init', undefined, {})).versions
    assert.ok(old[id])
    await call('save', { profile: { ...p, database: 'accounts' }, password })
    await call('connect', { id })
    const blocked = await svc.request(
      'execute',
      { id, sql: 'SELECT current_database()', maxRows: 1 },
      {},
      old,
    )
    assert.equal(blocked.code, 'SOURCE_CHANGED')
    assert.equal((await svc.request('connect', { id: reports }, {}, old)).code, 'SOURCE_CHANGED')
    assert.deepEqual(await runSQL(id, 'SELECT current_database()'), [['accounts']])
    console.log('PASS old pages cannot execute a query after another page changes the default database')
    await call('save', { profile: { ...p, readOnly: true }, password })
    assert.equal(
      (await svc.request('execute', { id: acct, sql: 'SELECT 1', maxRows: 1 }, page)).code,
      'DISCONNECTED',
    )
    await call('connect', { id })
    await call('pgBrowse', { id, database: 'warehouse', schema: 'reports' })
    await call('connect', { id: reports })
    const status = await call('execute', {
      id: reports,
      sql: 'SHOW default_transaction_read_only',
      maxRows: 1,
    })
    assert.deepEqual(status.results[0].rows, [['on']])
    assert.deepEqual(await rows(reports), [['warehouse', 'reports', 73]])
    const quoted = 'Sales / 月"度'
    sql(`CREATE ROLE viewer LOGIN PASSWORD '${password}';
      REVOKE CONNECT ON DATABASE warehouse FROM PUBLIC;
      GRANT CONNECT ON DATABASE warehouse TO analyst;
      \\connect warehouse
      CREATE SCHEMA "Sales / 月""度" AUTHORIZATION analyst;
      CREATE TABLE "Sales / 月""度"."order.items" ("item#id" integer primary key);
      INSERT INTO "Sales / 月""度"."order.items" VALUES (74);
      GRANT SELECT ON "Sales / 月""度"."order.items" TO analyst;`)
    const other = await call('save', {
      profile: {
        ...blankProfile('postgres'),
        port: Number(port),
        user: 'viewer',
        name: 'Viewer',
        readOnly: true,
      },
      password,
    })
    const restricted = await call('connect', { id: other.id })
    assert.deepEqual(restricted.directory.databases, ['accounts', 'archived', 'postgres'])
    assert.equal(
      (await svc.request('pgBrowse', { id: other.id, database: 'warehouse', schema: 'reports' }, page)).ok,
      false,
    )
    assert.equal(
      (await svc.request('connect', { id: targetId(other, 'warehouse', 'reports') }, page)).ok,
      false,
    )
    assert.deepEqual(
      (await call('pgBrowse', { id: other.id, database: 'archived', auto: true })).directory.schemaStats,
      [],
    )
    assert.deepEqual(await rows(reports), [['warehouse', 'reports', 73]])
    await call('remove', { id: other.id })
    const quotedId = targetId(p, 'warehouse', quoted)
    const catalog = await call('connect', { id: quotedId })
    assert.equal(catalog.tables[0].schema, quoted)
    assert.deepEqual(await runSQL(quotedId, 'SELECT current_schema(), "item#id" FROM "order.items"'), [
      [quoted, 74],
    ])
    const pageData = await call('browse', {
      id: quotedId,
      table: 'order.items',
      filters: [],
      search: '',
      offset: 0,
      size: 20,
    })
    assert.deepEqual(pageData.rows, [[74]])
    assert.ok(pageData.sql.includes('"Sales / 月""度"."order.items"'))
    console.log('PASS two logins with different grants and quoted Unicode identifiers')
    await call('remove', { id })
    assert.equal((await call('init')).profiles.length, 1)
    console.log(
      'PASS protected transactions, root-only settings, endpoint validation, complete disconnect, restore and removal',
    )
  } finally {
    try {
      await svc.close()
    } finally {
      await dispose()
    }
  }
}

await cluster(verifyPostgres, { pg14: process.argv.includes('--pg14') })
