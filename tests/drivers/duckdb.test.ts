import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { spawnNode } from '../../src/server/bridge'
import { Service } from '../../src/server/service'
import { blankProfile, DEMO_ID, type Method, type Output, type Params } from '../../src/shared/model'
import { explainPlan } from '../../src/shared/sql/plan'
import { copyColumns } from '../../src/shared/data/copy'
import { literal } from '../../src/shared/sql/statements'
import { relations } from '../../src/shared/sql/joins'

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-duckdb-'))
  const svc = new Service({
    root,
    mode: 'local',
    user: 'test',
    shared: join(root, 'shared'),
    spawn: spawnNode,
  })
  t.after(async () => {
    await svc.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
  })
  const run = async <M extends Method>(method: M, args: Params<M>): Promise<Output<M>> => {
    const reply = await svc.request(method, args)
    assert.equal(reply.ok, true, reply.error)
    return reply.data as Output<M>
  }
  const input = { ...blankProfile('duckdb'), file: '数据分析.duckdb' }
  const profile = await run('save', { profile: input, create: true })
  const id = profile.id
  const execute = (sql: string) => run('execute', { id, sql, approved: true, maxRows: 20 })
  const sql = async (sql: string) => {
    const reply = await execute(sql)
    for (const result of reply.results) assert.ifError(result.error)
    return reply.results.at(-1)!
  }
  return { run, svc, root, id, profile, input, sql, execute }
}

test('DuckDB worker publishes a fresh file without overwriting, releases locks and enforces file boundaries', async (t) => {
  const { run, svc, root, profile, input, id, sql, execute } = await fixture(t)
  const path = join(root, 'databases', input.file)
  const original = readFileSync(path)
  assert.equal(original.toString('utf8', 8, 12), 'DUCK')
  assert.equal(profile.database, input.file)
  assert.equal(profile.user, '')
  assert.equal(profile.host, '')
  assert.equal(profile.port, 0)
  for (const file of [
    input.file,
    '../outside.duckdb',
    '/tmp/outside.duckdb',
    'other.db',
    'other.duckdb.wal',
  ]) {
    const result = await svc.request('save', { profile: { ...input, file }, create: true })
    assert.equal(result.ok, false)
  }
  assert.deepEqual(readFileSync(path), original)
  const missing = { ...input, file: 'missing.duckdb' }
  assert.equal((await svc.request('test', { profile: missing, create: true })).ok, false)
  assert.equal(existsSync(join(root, 'databases', missing.file)), false)
  assert.equal(
    (await svc.request('save', { profile: { ...missing, readOnly: true }, create: true })).ok,
    false,
  )
  assert.equal(
    (
      await svc.request('save', {
        profile: {
          ...missing,
          ssh: { host: 'localhost', port: 22, user: 'a', auth: 'agent', fingerprint: 'none' },
        },
        create: true,
      })
    ).ok,
    false,
  )
  assert.match((await run('test', { profile })).version, /^DuckDB /)
  assert.equal((await run('connect', { id })).schema, 'main')
  const outside = join(root, 'test-secret.txt')
  writeFileSync(outside, 'private example')
  for (const statement of [
    'SET enable_external_access=true',
    'SET lock_configuration=false',
    `SELECT * FROM read_text(${literal('duckdb', outside)})`,
    `COPY (SELECT 1) TO ${literal('duckdb', outside + '.out')}`,
    "ATTACH 'other.duckdb' AS other",
  ])
    assert.ok((await execute(statement)).results[0].error, statement)
  assert.equal(existsSync(outside + '.out'), false)
  await sql(
    'CREATE SCHEMA "订单"; CREATE TABLE "订单"."商品"(id INTEGER); INSERT INTO "订单"."商品" VALUES(1)',
  )
  assert.ok((await run('test', { profile })).schemas.includes('订单'))
  assert.equal((await svc.request('test', { profile: input })).ok, false)
  assert.equal((await svc.request('backup', { id })).ok, false)
  assert.equal(
    (await svc.request('sibling', { id, database: 'other', schema: '', name: 'other', remember: false })).ok,
    false,
  )
  const ro = await run('save', { profile: { ...profile, schema: '订单', readOnly: true } })
  assert.deepEqual(
    (await run('connect', { id })).tables.map((t) => t.name),
    ['商品'],
  )
  assert.deepEqual((await sql('SELECT id FROM "商品"')).rows, [[1]])
  await assert.rejects(() => execute('DELETE FROM "商品"'), /只读/)
  await assert.rejects(() => run('transaction', { id, action: 'begin' }), /只读/)
  assert.match((await run('test', { profile: { ...ro, id: '' } })).version, /DuckDB/)
  await run('disconnect', { id })
  await run('connect', { id })
  assert.equal((await sql('SELECT COUNT(*) FROM "商品"')).rows[0][0], 1)
})

test('DuckDB keeps composite order across page boundaries and a streamed export of a subset of columns', async (t) => {
  const { run, svc, id, sql } = await fixture(t)
  await run('connect', { id })
  await sql(
    "CREATE TABLE sorted_rows(id INTEGER PRIMARY KEY, region VARCHAR, amount DECIMAL(30, 10)); INSERT INTO sorted_rows VALUES (5,'A',0.1),(3,'A',0.1),(2,'B',1),(4,'A',9007199254740993.1),(1,'B',2);",
  )
  await run('catalog', { id })
  const source = {
    table: 'sorted_rows',
    filters: [],
    search: '',
    offset: 0,
    size: 2,
    sort: [
      { column: 'region', desc: false },
      { column: 'amount', desc: true },
    ],
  }
  const ids: number[] = []
  for (const offset of [0, 2, 4]) {
    const out = await run('browse', { id, ...source, offset })
    assert.equal(out.count, 5)
    ids.push(...out.rows.map((r) => Number(r[0])))
  }
  assert.deepEqual(ids, [4, 3, 5, 1, 2])
  const data = await run('exportTable', {
    id,
    source,
    columns: ['id'],
    expected: 5,
    format: 'json',
    safe: true,
    name: 'ranked',
  })
  const file = svc.takeDownload(data!.token!)!
  try {
    const contents = JSON.parse(readFileSync(file.path, 'utf8').replace(/^\ufeff/, ''))
    assert.deepEqual(
      contents,
      ids.map((id) => ({ id })),
    )
  } finally {
    await file.dispose()
  }
})

test('DuckDB metadata, exact values, positional bindings, streaming, optimistic edits and transaction recovery', async (t) => {
  const { run, svc, id, sql, execute } = await fixture(t)
  await run('connect', { id })
  await sql(`CREATE TABLE parent(a INTEGER, b INTEGER, PRIMARY KEY(a,b));
    CREATE TABLE orders(id BIGINT PRIMARY KEY, name VARCHAR COLLATE NOCASE, amount DECIMAL(30,10), day DATE, flag BOOLEAN, data BLOB, a INTEGER,b INTEGER,
      total DECIMAL(31,10) AS (amount+1), FOREIGN KEY(a,b) REFERENCES parent(a,b));
    CREATE INDEX idx_orders ON orders(name,day);
    CREATE VIEW summary AS SELECT id, name FROM orders;
    INSERT INTO parent VALUES(1,2);`)
  const { tables } = await run('catalog', { id })
  const table = tables.find((t) => t.name === 'orders')!
  assert.equal(table.columns[0].pk, true)
  assert.equal(table.columns.at(-1)?.generated, true)
  assert.equal(tables.find((t) => t.name === 'summary')?.kind, 'view')
  assert.deepEqual(table.indexes.find((i) => i.name === 'idx_orders')?.columns, ['name', 'day'])
  assert.deepEqual(relations(tables)[0].pairs, [
    { column: 'a', target: 'a' },
    { column: 'b', target: 'b' },
  ])
  assert.match(await run('ddl', { id, table: 'orders' }), /CREATE INDEX idx_orders/)
  assert.match(await run('ddl', { id, table: 'summary' }), /CREATE VIEW/i)
  const values = [
    '9007199254740993',
    "O'Neil 中文 %_!",
    '123456789012345.1234567890',
    '2026-03-02',
    true,
    1,
    2,
  ]
  const insert = {
    id,
    table: 'orders',
    columns: ['id', 'name', 'amount', 'day', 'flag', 'a', 'b'],
    rows: [values],
  }
  assert.equal(await run('import', insert), 1)
  const view = { id, table: 'orders', filters: [], search: '%_!', offset: 0, size: 1 }
  const first = await run('browse', view)
  assert.equal(first.count, 1)
  assert.deepEqual(first.rows[0], [...values.slice(0, 5), null, 1, 2, '123456789012346.1234567890'])
  const bound = await run('execute', {
    id,
    sql: 'SELECT :name, :name, :n::INT, :empty, $$:no;$$',
    maxRows: 1,
    parameters: [
      { name: 'name', value: "中文';--" },
      { name: 'n', value: 7 },
      { name: 'empty', value: null },
    ],
  })
  assert.deepEqual(bound.results[0].rows, [["中文';--", "中文';--", 7, null, ':no;']])
  assert.equal((await sql("SELECT 'abc'::BLOB")).fields[0].binary, true)
  const limited = await sql('SELECT i FROM range(10000) t(i)')
  assert.equal(limited.more, true)
  assert.equal(limited.rows.length, 20)
  const plan = await run('execute', { id, sql: 'SELECT * FROM orders', maxRows: 1, explain: true })
  assert.ok(explainPlan('duckdb', plan.results[0]).steps.some((s) => s.kind === 'scan'))
  const change = {
    id,
    table: 'orders',
    changes: [{ action: 'update' as const, original: first.rows[0], values: { name: 'Updated' } }],
  }
  await run('transaction', { id, action: 'begin' })
  assert.equal(await run('apply', change), 1)
  await run('transaction', { id, action: 'rollback' })
  assert.deepEqual((await run('browse', view)).rows, first.rows)
  await sql('UPDATE orders SET name=lower(name)')
  await assert.rejects(() => run('apply', change), /原始记录/)
  await run('transaction', { id, action: 'begin' })
  await sql('INSERT INTO parent VALUES(3,4)')
  await assert.rejects(() => run('import', insert), /回滚/)
  assert.equal((await run('catalog', { id })).needsRollback, true)
  await assert.rejects(() => run('transaction', { id, action: 'commit' }), /回滚/)
  await run('transaction', { id, action: 'rollback' })
  assert.deepEqual((await sql('SELECT * FROM parent')).rows, [[1, 2]])
  assert.ok((await execute('SELECT bad_column')).results[0].error)
  const slow = svc.request('execute', {
    id,
    sql: 'SELECT sum(sin(i)) FROM range(10000000000) t(i)',
    maxRows: 1,
  })
  await wait(100)
  await run('cancel', { id })
  assert.match((await slow).error ?? '', /取消/)
  assert.deepEqual((await sql('SELECT 42')).rows, [[42]])
})

test('DuckDB is a transactional source and target for filtered multi-batch transfer and verification', async (t) => {
  const { run, id, sql } = await fixture(t)
  await run('connect', { id })
  await run('connect', { id: DEMO_ID })
  await sql(`CREATE TABLE source(id BIGINT PRIMARY KEY, name VARCHAR);
    INSERT INTO source SELECT i, 'test-'||i FROM range(4097) t(i)`)
  const table = (await run('catalog', { id })).tables[0]
  const mapping = table.columns.map((c) => ({ from: c.name, to: c.name }))
  const args = {
    source: id,
    table: 'source',
    target: DEMO_ID,
    destination: 'copy_src',
    mapping,
    create: copyColumns('sqlite', table.columns, 'duckdb'),
    expected: 4097,
    limit: 5000,
  }
  assert.equal(await run('transfer', args), 4097)
  const sqlite = (await run('catalog', { id: DEMO_ID })).tables.find((t) => t.name === 'copy_src')!
  assert.equal((await run('compareRows', args)).count.same, 4097)
  const back = {
    ...args,
    source: DEMO_ID,
    table: sqlite.name,
    target: id,
    destination: 'copy_back',
    create: copyColumns('duckdb', sqlite.columns, 'sqlite'),
    expected: 2049,
    sourceView: {
      table: sqlite.name,
      filters: [{ column: 'id', op: 'gte' as const, value: '2048' }],
      search: '',
      offset: 0,
      size: 20,
    },
  }
  await assert.rejects(() => run('transfer', { ...back, expected: 2048 }), /行数/)
  assert.equal((await run('catalog', { id })).tables.length, 1)
  assert.equal(await run('transfer', back), 2049)
  await run('catalog', { id })
  assert.equal(
    await run('transfer', {
      ...back,
      source: id,
      table: 'copy_back',
      destination: 'local_copy',
      sourceView: undefined,
    }),
    2049,
  )
  assert.deepEqual((await sql('SELECT min(id), max(id), count(*) FROM local_copy')).rows, [
    [2048, 4096, 2049],
  ])
})

test('DuckDB backs up a closed or read-only database, restores independent files and rejects invalid snapshots', async (t) => {
  const { run, svc, id, profile, root, sql } = await fixture(t)
  await run('connect', { id })
  await sql(
    'CREATE TABLE data AS SELECT i, md5(i::VARCHAR) AS tag FROM range(100001) t(i);CREATE VIEW sample AS SELECT i FROM data WHERE i=42',
  )
  await assert.rejects(() => run('backup', { id }), /断开/)
  await run('disconnect', { id })
  const snapshot = await run('backup', { id })
  assert.ok(snapshot?.token)
  assert.match(snapshot.name, /\.duckdb$/)
  const download = svc.takeDownload(snapshot.token)!
  assert.equal(svc.takeDownload(snapshot.token), undefined)
  const bytes = readFileSync(download.path)
  await download.dispose()
  assert.ok(bytes.length > 1024 * 1024)
  assert.deepEqual(bytes, readFileSync(join(root, 'databases', profile.file)))
  const dest = { ...profile, id: '', file: '新副本.ddb' }
  const upload = (target: typeof dest, data: Buffer) =>
    svc.restoreUpload(
      { profile: target },
      (async function* () {
        yield data.subarray(0, 512)
        yield data.subarray(512)
      })(),
    )
  assert.equal((await upload({ ...dest, file: '../outside.duckdb' }, bytes)).ok, false)
  assert.equal((await upload({ ...dest, engine: 'sqlite', file: 'wrong.db' }, bytes)).ok, false)
  const corrupt = Buffer.alloc(4096)
  corrupt.write('DUCK', 8)
  assert.equal((await upload(dest, corrupt)).ok, false)
  assert.equal(existsSync(join(root, 'databases', dest.file)), false)
  assert.equal((await upload(dest, Buffer.alloc(512))).ok, false)
  const restored = await upload(dest, bytes)
  assert.ok(restored.ok, restored.error)
  const copy = (restored.data as typeof profile).id
  assert.equal((await upload(dest, bytes)).ok, false)
  await run('connect', { id: copy })
  const check = await run('execute', {
    id: copy,
    sql: 'SELECT COUNT(*) FROM data;SELECT * FROM sample;DELETE FROM data',
    approved: true,
    maxRows: 5,
  })
  assert.deepEqual(check.results[0].rows, [[100001]])
  assert.deepEqual(check.results[1].rows, [[42]])
  assert.ifError(check.results[2].error)
  await run('save', { profile: { ...profile, readOnly: true } })
  await run('connect', { id })
  assert.deepEqual((await sql('SELECT COUNT(*) FROM data')).rows, [[100001]])
  const second = await run('backup', { id })
  assert.ok(second?.token)
  await svc.takeDownload(second.token)!.dispose()
  const conflict = '冲突.duckdb'
  writeFileSync(join(root, 'databases', conflict + '.wal'), 'pending log')
  assert.equal((await upload({ ...dest, file: conflict }, bytes)).ok, false)
  assert.equal((await svc.request('save', { profile: { ...dest, file: conflict }, create: true })).ok, false)
  assert.equal(existsSync(join(root, 'databases', conflict)), false)
})

test('DuckDB connection tests honor the transaction owner across web pages', async (t) => {
  const { run, svc, id, profile } = await fixture(t)
  await run('connect', { id })
  const started = await svc.request('transaction', { id, action: 'begin' }, {})
  assert.ok(started.ticket)
  const page = { [id]: started.ticket }
  assert.equal((await svc.request('test', { profile }, {})).code, 'TX_BUSY')
  assert.ok((await svc.request('test', { profile }, page)).ok)
  assert.ok((await svc.request('transaction', { id, action: 'rollback' }, page)).ok)
})
