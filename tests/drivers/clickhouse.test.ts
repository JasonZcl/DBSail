import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { blankProfile, DEMO_ID, type Method, type Output, type Params } from '../../src/shared/model'
import { explainPlan } from '../../src/shared/sql/plan'
import { copyColumns } from '../../src/shared/data/copy'
import { spawnNode } from '../../src/server/bridge'
import { Service } from '../../src/server/service'
import { Session } from '../../src/server/session'
import { findObjects } from '../../src/server/catalog/objectSearch'
import { clickhouse } from '../fixtures/instances'
import { localJump } from '../fixtures/sshLab'

const format = 'JSONCompactEachRowWithNamesAndTypes'
const password = 'example:/?& secret'
const exact = '18446744073709551615'
const amount = '123456789012345.123456789'
const row = '[' + exact + ', "上海", ' + amount + ']'
const result = '["id","name","amount"]\n["UInt64","Nullable(String)","Decimal(30, 10)"]\n' + row + '\n'

async function mock(t: TestContext, respond: (body: string, res: ServerResponse, url: URL) => void) {
  const requests: { body: string; url: URL; authorization?: string; method?: string }[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    const url = new URL(req.url!, 'http://127.0.0.1')
    requests.push({ body, url, authorization: req.headers.authorization, method: req.method })
    res.setHeader('X-ClickHouse-Format', format)
    respond(body, res, url)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const port = (server.address() as AddressInfo).port
  const profile = { ...blankProfile('clickhouse'), readOnly: false, port }
  return { profile, requests }
}

test('ClickHouse enforces read-only mode, protects parameters and streams exact values over HTTP and SSH', async (t) => {
  const { profile, requests } = await mock(t, (body, res, url) => {
    if (body === 'SELECT version()' && url.searchParams.has('cancel_http_readonly_queries_on_client_close')) {
      res.writeHead(500)
      res.end(
        "Code: 164. Cannot modify 'cancel_http_readonly_queries_on_client_close' setting in readonly mode.",
      )
    } else if (body === 'SELECT version()') res.end('["version()"]\n["String"]\n["26.1"]\n')
    else if (body === 'SHOW DATABASES') res.end('["name"]\n["String"]\n["default"]\n')
    else if (body === 'SELECT empty') res.end('["a","a"]\n["Int32","String"]\n')
    else if (body === 'SELECT numbers') res.end(result + row + '\n')
    else if (body === 'SELECT nested')
      res.end(
        '["id","nums","amounts","attrs"]\n["UInt64","Array(UInt8)","Array(Decimal(30, 10))","Map(String, UInt64)"]\n[5,[1,2],[' +
          amount +
          '],{"0":' +
          exact +
          '}]\n',
      )
    else if (body === 'SELECT failed') res.end(result + 'Code: 241. Memory limit exceeded\n')
    else if (body === 'SELECT malformed') res.end(result + '["incomplete"]\n')
    else if (body === 'SELECT bad_format') {
      res.setHeader('X-ClickHouse-Format', 'CSV')
      res.end('one,two')
    } else if (body === 'SELECT forbidden') {
      res.writeHead(403)
      res.end('access denied ' + password)
    } else {
      const bytes = Buffer.from(result)
      const cut = bytes.indexOf('上') + 1
      res.write(bytes.subarray(0, cut))
      setImmediate(() => res.end(bytes.subarray(cut)))
    }
  })
  const jump = await localJump([profile.port])
  t.after(() => jump.close())
  const s = new Session({ ...profile, ssh: jump.profile }, password, jump.password)
  try {
    const info = await s.test()
    assert.equal(info.version, 'ClickHouse 26.1')
    assert.deepEqual(info.databases, ['default'])
    const parameters = [
      { name: 'v', value: "O'Neil\\x\t\r\n中文" },
      { name: 'n', value: 42 },
      { name: 'nil', value: null },
    ]
    const bound = (await s.execute({ sql: 'SELECT :v, :n, :nil, :v', parameters, maxRows: 1 })).results[0]
    assert.ifError(bound.error)
    assert.deepEqual(bound.rows, [[exact, '上海', amount]])
    assert.equal(bound.sql.includes("O'Neil"), false)
    const sent = requests.at(-1)!
    assert.ok(
      sent.body.includes(
        'SELECT {dbsail_1:String}, {dbsail_2:Int64}, {dbsail_3:Nullable(String)}, {dbsail_1:String}',
      ),
    )
    assert.ok(sent.body.includes("O'Neil\\\\x\\t\\r\\n中文"))
    assert.ok(sent.body.includes('name="param_dbsail_3"\r\n\r\n\\N\r\n'))
    assert.equal(sent.url.searchParams.has('cancel_http_readonly_queries_on_client_close'), false)
    const empty = await s.db.query('SELECT empty')
    assert.deepEqual(
      empty.fields.map((f) => f.name),
      ['a', 'a'],
    )
    assert.deepEqual(empty.rows, [])
    const limited = await s.db.query('SELECT numbers', [], 1)
    assert.equal(limited.more, true)
    assert.equal(limited.rows.length, 1)
    assert.deepEqual((await s.db.query('SELECT nested')).rows, [
      ['5', '[1,2]', '[' + amount + ']', '{"0":' + exact + '}'],
    ])
    await assert.rejects(() => s.db.query('SELECT failed'), /Memory limit/)
    await assert.rejects(() => s.db.query('SELECT malformed'), /列数/)
    await assert.rejects(() => s.db.query('SELECT bad_format'), /FORMAT/)
    await assert.rejects(
      () => s.db.query('SELECT forbidden'),
      (e) => /权限/.test(String(e)) && !String(e).includes(password),
    )
    const count = requests.length
    for (const sql of [
      'INSERT INTO t VALUES(1)',
      'SELECT 1; DROP TABLE t',
      'ALTER TABLE t DELETE WHERE 1',
      'SET readonly=0',
      "SELECT 1 INTO OUTFILE '/tmp/out'",
    ])
      await assert.rejects(() => s.execute({ sql, approved: true, maxRows: 5 }), /只读/)
    await assert.rejects(() => s.transaction('begin'), /只读/)
    await assert.rejects(() => s.importRows({ id: '', table: 't', columns: ['x'], rows: [[1]] }), /只读/)
    assert.equal(requests.length, count)
    assert.equal(jump.forwards, count)
    for (const r of requests) {
      assert.equal(r.method, 'POST')
      assert.equal(r.authorization, 'Basic ' + Buffer.from('default:' + password).toString('base64'))
      assert.equal(r.url.searchParams.get('readonly'), '1')
      assert.equal(r.url.searchParams.get('default_format'), format)
      assert.doesNotMatch(r.url.href, /O'Neil|secret|param_|query=/)
    }
  } finally {
    await s.close()
  }
})

test('ClickHouse catalog treats sparse keys as non-unique and can stream into a writable database', async (t) => {
  let started!: () => void
  const pending = new Promise<void>((resolve) => {
    started = resolve
  })
  const { profile, requests } = await mock(t, (body, res) => {
    if (body === 'SELECT version()') res.end('["version()"]\n["String"]\n["26.1"]\n')
    else if (body.includes('FROM system.tables'))
      res.end(
        '["name","engine","comment","primary_key","sorting_key"]\n["String","String","String","String","String"]\n["orders","MergeTree","订单","id","id"]\n["summary","View","","",""]\n',
      )
    else if (body.includes('FROM system.columns'))
      res.end(
        '["table","name","type","default_kind","default_expression","comment"]\n["String","String","String","String","String","String"]\n["orders","id","UInt64","","",""]\n["orders","name","LowCardinality(Nullable(String))","","",""]\n["orders","amount","Decimal(30, 10)","","",""]\n',
      )
    else if (body.startsWith('SHOW CREATE TABLE'))
      res.end(
        '["statement"]\n["String"]\n["CREATE TABLE orders (id UInt64) ENGINE = MergeTree ORDER BY id"]\n',
      )
    else if (body.includes('COUNT(*)')) res.end('["count"]\n["UInt64"]\n[1]\n')
    else if (body === 'SELECT slow') started()
    else res.end(result)
  })
  const root = mkdtempSync(join(tmpdir(), 'dbsail-ch-'))
  const svc = new Service({ root, mode: 'local', user: 'test', shared: join(root, 'team'), spawn: spawnNode })
  t.after(async () => {
    await svc.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const run = async <M extends Method>(method: M, args: Params<M>): Promise<Output<M>> => {
    const reply = await svc.request(method, args)
    assert.ok(reply.ok, reply.error)
    return reply.data as Output<M>
  }
  const saved = await run('save', { profile, password })
  assert.equal(saved.readOnly, true)
  const id = saved.id
  const catalog = await run('connect', { id })
  const table = catalog.tables[0]
  assert.equal(catalog.tables[1].kind, 'view')
  assert.equal(table.columns[0].pk, false)
  assert.equal(table.indexes[0].unique, false)
  assert.equal(table.columns[1].nullable, true)
  assert.match(await run('ddl', { id, table: 'orders' }), /ENGINE = MergeTree/)
  const page = await run('browse', { id, table: 'orders', size: 50, offset: 0, filters: [], search: '海_%' })
  assert.equal(page.count, 1)
  assert.deepEqual(page.rows, [[exact, '上海', amount]])
  assert.ok(requests.at(-1)!.body.includes('positionCaseInsensitiveUTF8'))
  await run('connect', { id: DEMO_ID })
  const mapping = table.columns.map((c) => ({ from: c.name, to: c.name }))
  const args = {
    source: id,
    table: table.name,
    target: DEMO_ID,
    destination: 'ch_orders',
    mapping,
    limit: 5,
    expected: 1,
    create: copyColumns('sqlite', table.columns, 'clickhouse'),
  }
  assert.equal(await run('transfer', args), 1)
  const data = await run('execute', { id: DEMO_ID, sql: 'SELECT * FROM ch_orders', maxRows: 1 })
  assert.deepEqual(data.results[0].rows, page.rows)
  const target = await run('save', {
    profile: { ...blankProfile('duckdb'), file: 'out.duckdb' },
    create: true,
  })
  await run('connect', { id: target.id })
  assert.equal(
    await run('transfer', {
      ...args,
      target: target.id,
      create: copyColumns('duckdb', table.columns, 'clickhouse'),
    }),
    1,
  )
  const copy = await run('execute', { id: target.id, sql: 'SELECT * FROM ch_orders', maxRows: 1 })
  assert.deepEqual(copy.results[0].rows, [[exact, '上海', amount + '0']])
  await assert.rejects(
    () =>
      run('transfer', {
        ...args,
        source: DEMO_ID,
        table: 'ch_orders',
        target: id,
        destination: 'new_orders',
      }),
    /只读/,
  )
  await assert.rejects(() => run('backup', { id }))
  const stopped = svc.request('execute', { id, sql: 'SELECT slow', maxRows: 1, timeout: 5 })
  await Promise.race([
    pending,
    stopped.then((reply) => assert.fail(reply.error ?? 'Slow query finished before cancellation')),
  ])
  await run('cancel', { id })
  assert.match((await stopped).error!, /取消/)
  assert.deepEqual(
    (await run('execute', { id, sql: 'SELECT * FROM orders', maxRows: 1 })).results[0].rows,
    page.rows,
  )
})

for (const { profile, password } of clickhouse)
  test('Live ClickHouse queries, limits, plans, cancellation and optional system catalog', async () => {
    const s = new Session(profile, password)
    try {
      const catalog = await s.connect()
      assert.match(catalog.version, /^ClickHouse /)
      const value = "上海';--\\N\t\r\n\0"
      const parameters = [
        { name: 'v', value },
        { name: 'n', value: 7 },
        { name: 'nil', value: null },
        { name: 'flag', value: true },
      ]
      const result = (
        await s.execute({
          sql: "SELECT :v,:v,:n,:nil,:flag,toUInt64('18446744073709551615'),toDecimal128('123456789012345.123456789',9)",
          maxRows: 1,
          parameters,
        })
      ).results[0]
      assert.ifError(result.error)
      assert.deepEqual(result.rows, [[value, value, '7', null, true, exact, amount]])
      const small = await s.db.query('SELECT number FROM numbers(5000)', [], 3)
      assert.equal(small.more, true)
      assert.equal(small.rows.length, 3)
      const plan = (
        await s.execute({
          sql: 'SELECT number FROM numbers(42) ORDER BY number DESC',
          maxRows: 1,
          explain: true,
        })
      ).results[0]
      assert.ifError(plan.error)
      assert.ok(explainPlan('clickhouse', plan).steps.length)
      const nested = await s.db.query(
        "SELECT toUInt64(5), [1,2], [toDecimal128('123456789012345.123456789',9)]",
      )
      assert.deepEqual(nested.rows, [['5', '[1,2]', '[' + amount + ']']])
      const slow = assert.rejects(s.db.query('SELECT sleep(2)'), /abort/i)
      await wait(75)
      await s.cancel()
      await slow
      assert.deepEqual((await s.db.query('SELECT 42')).rows, [[42]])
    } finally {
      await s.close()
    }
    if (!process.env.DBSAIL_SCOPE_TEST) return
    const sys = new Session({ ...profile, database: 'system' }, password)
    try {
      const catalog = await sys.connect()
      assert.ok(catalog.tables.some((t) => t.name === 'databases'))
      assert.match(await sys.ddl('databases'), /CREATE TABLE/i)
      const tables = await findObjects(sys.db, 'system', {
        term: 'DATABASES',
        kind: 'table',
        exact: true,
        limit: 20,
      })
      assert.ok(tables.items.some((h) => h.table === 'databases' && h.kind === 'table'))
      const columns = await findObjects(sys.db, 'system', {
        term: 'name',
        kind: 'all',
        exact: false,
        limit: 3,
      })
      assert.ok(columns.more)
      assert.equal(columns.items.length, 3)
      const opts = { id: profile.id, table: 'databases', filters: [], search: 'system', size: 20, offset: 0 }
      const page = await sys.browse(opts)
      assert.ok(page.count > 0)
      await sys.startRead({ table: opts.table, columns: ['name'], view: opts })
      assert.ok((await sys.readNext()).some((r) => r[0] === 'system'))
    } finally {
      await sys.close()
    }
  })
