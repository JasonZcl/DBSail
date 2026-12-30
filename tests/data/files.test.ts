import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import Papa from 'papaparse'
import { previewFile } from '../../src/shared/data/streamFile'
import { serialize } from '../../src/shared/data/exchange'
import { spawnNode } from '../../src/server/bridge'
import { startWeb } from '../../src/server/web/http'
import { Service } from '../../src/server/service'
import { DEMO_ID, type Params, type Method, type Output } from '../../src/shared/model'

const source = {
  table: 'products_export',
  search: '',
  filters: [],
  offset: 40,
  size: 20,
  sort: { column: 'id', desc: true },
}
const id = DEMO_ID
const options: Params<'exportTable'> = {
  id,
  source,
  name: '测试产品',
  safe: true,
  columns: ['id', 'price', 'code', 'note'],
  expected: 50123,
  format: 'csv',
}
async function setup(t: TestContext, desktop = false) {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-export-'))
  const dest = join(root, 'saved.db')
  const svc = new Service({
    root,
    shared: join(root, 'shared'),
    user: 'test',
    mode: desktop ? 'desktop' : 'local',
    spawn: spawnNode,
    saveFile: desktop ? async () => dest : undefined,
  })
  t.after(async () => {
    await svc.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
  })
  const run = async <M extends Method>(m: M, p: Params<M>) => {
    const r = await svc.request(m, p)
    assert.equal(r.ok, true, r.error)
    return r.data as Output<M>
  }
  const sql = async (sql: string) => {
    const result = await run('execute', { sql, approved: true, maxRows: 10, id })
    result.results.forEach((r) => assert.ifError(r.error))
    return result.results[0].rows
  }
  await run('connect', { id })
  return { svc, sql, run, root, dest }
}
async function data({ sql, run }: Awaited<ReturnType<typeof setup>>) {
  await sql(
    'CREATE TABLE products_export(id INTEGER PRIMARY KEY,price INTEGER,code TEXT,note TEXT,photo BLOB)',
  )
  await sql(`WITH RECURSIVE seq(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<50123)
 INSERT INTO products_export SELECT i,9007199254740993,printf('%07d', i), CASE WHEN i=2 THEN NULL ELSE '=商品"🍋, '||char(10)||'''折扣''' END,x'0001FF' FROM seq`)
  await run('catalog', { id })
}
test('Streaming CSV, TSV, JSON, JSONL and SQL export exact selected columns over 50k rows, including the last chunk', async (t) => {
  const ctx = await setup(t)
  const { run, svc, root } = ctx
  await data(ctx)
  for (const format of ['csv', 'tsv', 'json', 'jsonl', 'sql'] as const) {
    const info = await run('exportTable', { ...options, format })
    assert.ok(info?.token)
    assert.equal(info.rows, 50123)
    const file = svc.takeDownload(info.token)
    assert.ok(file)
    try {
      assert.equal(svc.takeDownload(info.token), undefined)
      const text = readFileSync(file.path, 'utf8')
      assert.equal(Buffer.byteLength(text), info.bytes)
      assert.equal(text.includes('⟨BLOB'), false)
      if (format === 'csv') {
        assert.equal(text[0], '\ufeff')
        const rows = Papa.parse<string[]>(text.slice(1))
        assert.deepEqual(rows.errors, [])
        assert.equal(rows.data.length, 50124)
        assert.deepEqual(rows.data[0], options.columns)
        assert.deepEqual(rows.data[1], ['50123', '9007199254740993', '0050123', "'=商品\"🍋, \n'折扣'"])
        assert.equal(rows.data.at(-1)![0], '1')
      } else if (format === 'tsv' || format === 'jsonl') {
        const preview = await previewFile(new Blob([text]), format)
        assert.deepEqual(preview.columns, options.columns)
        assert.equal(preview.count, 50123)
        const row = [50123, '9007199254740993', '0050123', "=商品\"🍋, \n'折扣'"]
        assert.deepEqual(
          preview.rows[0],
          format === 'tsv' ? [String(row[0]), row[1], row[2], "'" + row[3]] : row,
        )
        const single = serialize(format, options.columns, [row], 'sqlite', 'products_export')
        assert.ok(typeof single === 'string' && text.startsWith(single))
        if (format === 'jsonl')
          assert.deepEqual(JSON.parse(text.trimEnd().split('\n').at(-2)!), {
            id: 2,
            price: '9007199254740993',
            code: '0000002',
            note: null,
          })
      } else if (format === 'json') {
        const rows = JSON.parse(text)
        assert.equal(rows.length, 50123)
        assert.deepEqual(rows.at(-2), { id: 2, price: '9007199254740993', code: '0000002', note: null })
        assert.equal(rows[1000].id, 49123)
      } else {
        const verify = new DatabaseSync(':memory:')
        try {
          verify.exec(
            'CREATE TABLE 测试产品 (id INTEGER PRIMARY KEY,price INTEGER,code TEXT,note TEXT);BEGIN;' +
              text +
              'COMMIT;',
          )
          assert.equal(verify.prepare('SELECT COUNT(*) AS n FROM 测试产品').get()?.n, 50123)
          assert.equal(verify.prepare('SELECT note FROM 测试产品 WHERE id=2').get()?.note, null)
        } finally {
          verify.close()
        }
      }
    } finally {
      await file.dispose()
    }
  }
  assert.deepEqual(readdirSync(join(root, 'exports')), [])
  const filtered = await run('exportTable', {
    ...options,
    format: 'json',
    source: { ...source, filters: [{ column: 'id', op: 'lte', value: '42' }] },
    expected: 42,
  })
  const file = svc.takeDownload(filtered!.token!)!
  assert.equal(JSON.parse(readFileSync(file.path, 'utf8'))[0].id, 42)
  await file.dispose()
})
test('Cancelled, oversized, count-changed and binary exports publish no file and free the connection', async (t) => {
  const ctx = await setup(t)
  const { run, sql, svc, root } = ctx
  await data(ctx)
  for (const patch of [
    { expected: 999 },
    { expected: 99999 },
    { expected: 10000001 },
    { columns: ['photo'] },
    { columns: ['code', 'code'] },
  ]) {
    const res = await svc.request('exportTable', { ...options, ...patch })
    assert.equal(res.ok, false)
  }
  const pending = svc.request('exportTable', options)
  for (let i = 0; i < 400; i++) {
    const status = await run('progress', { id })
    if (status?.done) break
    await pause(5)
  }
  await run('cancel', { id })
  assert.match((await pending).error!, /取消/)
  assert.deepEqual(readdirSync(join(root, 'exports')), [])
  assert.deepEqual(await sql('SELECT 1'), [[1]])
})
test('Online SQLite backup includes WAL commits, triggers and binary data, refuses an open transaction', async (t) => {
  const { sql, run, root, svc } = await setup(t)
  await sql('PRAGMA journal_mode=WAL;CREATE TABLE payloads (id INTEGER PRIMARY KEY,content BLOB);')
  const db = new DatabaseSync(join(root, 'sail-demo.db'))
  try {
    db.exec(
      `CREATE TABLE logs (ref INTEGER);CREATE TRIGGER mirror AFTER INSERT ON payloads BEGIN INSERT INTO logs VALUES(NEW.id);END;INSERT INTO payloads VALUES(1,x'00A1FF');`,
    )
    assert.ok(existsSync(join(root, 'sail-demo.db-wal')))
    await run('transaction', { id, action: 'begin' })
    assert.match((await svc.request('backup', { id })).error!, /事务/)
    await run('transaction', { id, action: 'rollback' })
    const info = await run('backup', { id })
    assert.ok(info?.token)
    const file = svc.takeDownload(info.token)!
    const copy = new DatabaseSync(file.path)
    try {
      assert.equal(copy.prepare('PRAGMA quick_check').get()?.quick_check, 'ok')
      assert.equal(copy.prepare('SELECT hex(content) AS data FROM payloads').get()?.data, '00A1FF')
      copy.exec("INSERT INTO payloads VALUES (2,x'01')")
      assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM logs').get()?.n, 2)
      assert.deepEqual(await sql('SELECT COUNT(*) FROM logs'), [[1]])
    } finally {
      copy.close()
      await file.dispose()
    }
  } finally {
    db.close()
  }
})
test('Native publication is exclusive. Existing databases and files stay untouched', async (t) => {
  const { svc, run, dest, root } = await setup(t, true)
  const info = await run('backup', { id })
  assert.ok(info && !info.token)
  assert.equal(info.name, 'saved.db')
  assert.equal(readFileSync(dest).subarray(0, 16).toString(), 'SQLite format 3\0')
  writeFileSync(dest, 'do not replace')
  assert.equal((await svc.request('backup', { id })).ok, false)
  assert.equal(readFileSync(dest, 'utf8'), 'do not replace')
  assert.equal(
    readdirSync(root).some((f) => f.startsWith('.dbsail-')),
    false,
  )
})
test('Web downloads require an expiring path-scoped cookie and are single use and isolated per account', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-download-'))
  const alice = randomBytes(32).toString('hex'),
    bob = randomBytes(32).toString('hex')
  const server = await startWeb({ root, spawn: spawnNode, users: { alice, bob } })
  t.after(async () => {
    await server.close()
    rmSync(root, { force: true, recursive: true, maxRetries: 15, retryDelay: 120 })
  })
  const send = (token: string, method: string) =>
    fetch(server.origin + '/api', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, payload: { id } }),
    })
  const backup = async (token: string) => {
    await (await send(token, 'connect')).json()
    const response = await send(token, 'backup')
    const info = ((await response.json()) as any).data
    const url = server.origin + '/download/' + info.token
    const cookie = response.headers.get('Set-Cookie')!
    assert.match(cookie, /HttpOnly; SameSite=Strict/)
    assert.ok(cookie.includes('Path=/download/' + info.token))
    assert.equal(cookie.includes(token), false)
    return { url, cookie: cookie.split(';')[0] }
  }
  const a = await backup(alice),
    b = await backup(bob)
  const fetchFile = (url: string, cookie: string) => fetch(url, { headers: { Cookie: cookie } })
  assert.equal((await fetch(a.url)).status, 403)
  assert.equal((await fetchFile(a.url, b.cookie)).status, 404)
  const res = await fetchFile(a.url, a.cookie)
  assert.equal(res.status, 200)
  assert.match(res.headers.get('Content-Disposition')!, /attachment/)
  assert.equal(
    Buffer.from(await res.arrayBuffer())
      .subarray(0, 16)
      .toString(),
    'SQLite format 3\0',
  )
  assert.equal((await fetchFile(a.url, a.cookie)).status, 404)
  await (await send(bob, 'logout')).json()
  assert.equal((await fetchFile(b.url, b.cookie)).status, 403)
})

test('Desktop restore opens a verified independent copy, refuses an existing destination and malformed files', async (t) => {
  const { root, dest, svc, run } = await setup(t, true)
  await run('backup', { id })
  const demo = (await run('init', undefined)).profiles[0]
  const out = join(root, 'restored.db')
  const profile = { ...demo, name: 'new', file: out, id: '' }
  const restored = await run('restore', { profile, source: dest })
  assert.equal(restored.file, out)
  assert.ok((await run('connect', { id: restored.id })).tables.some((tab) => tab.name === 'orders'))
  const query = await run('execute', {
    id: restored.id,
    sql: 'DELETE FROM customers WHERE id<0;SELECT COUNT(*) FROM customers',
    approved: true,
    maxRows: 1,
  })
  assert.deepEqual(query.results[1].rows, [[24]])
  assert.match((await svc.request('restore', { profile, source: dest })).error!, /已存在/)
  writeFileSync(dest, Buffer.alloc(512))
  const bad = join(root, 'bad.db')
  assert.equal((await svc.request('restore', { profile: { ...profile, file: bad }, source: dest })).ok, false)
  assert.equal(existsSync(bad), false)
  assert.equal(
    readdirSync(root).some((f) => f.startsWith('.dbsail-')),
    false,
  )
})
test('Web backup upload uses the authenticated workspace only, validates SQLite, and never overwrites', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-restore-'))
  const token = randomBytes(32).toString('hex')
  const server = await startWeb({ root, spawn: spawnNode, token })
  t.after(async () => {
    await server.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
  })
  const input = join(root, 'example.db')
  const db = new DatabaseSync(input)
  db.exec("CREATE TABLE verify(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO verify VALUES(1,'小船')")
  db.close()
  const bytes = readFileSync(input)
  const request = async (method: string, payload?: unknown) => {
    const res = await fetch(server.origin + '/api', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, payload }),
    })
    return (await res.json()) as any
  }
  const { profiles } = (await request('init')).data
  const p = { ...profiles[0], id: '', file: '恢复.db', name: '工作区副本' }
  const send = async (profile: unknown, data: Uint8Array<ArrayBufferLike> = bytes, key = token) => {
    const res = await fetch(server.origin + '/restore', {
      method: 'POST',
      body: new Uint8Array(data),
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/octet-stream',
        'X-DBSail-Profile': encodeURIComponent(JSON.stringify(profile)),
      },
    })
    return (await res.json()) as any
  }
  assert.equal((await send(p, bytes, 'wrong')).ok, false)
  assert.equal((await request('restore', { profile: p, source: input })).ok, false)
  assert.equal((await send({ ...p, file: '../bad.db' })).ok, false)
  assert.equal((await send({ ...p, id: DEMO_ID })).ok, false)
  assert.equal((await send(p, Buffer.alloc(2048))).ok, false)
  const corrupt = Buffer.alloc(4096)
  corrupt.write('SQLite format 3\0')
  assert.equal((await send(p, corrupt)).ok, false)
  const first = await send(p)
  assert.equal(first.ok, true, first.error)
  assert.equal(first.data.file, '恢复.db')
  assert.equal((await send(p)).ok, false)
  const id = first.data.id
  assert.ok((await request('connect', { id })).ok)
  assert.deepEqual(
    (await request('execute', { id, maxRows: 1, sql: 'SELECT * FROM verify' })).data.results[0].rows,
    [[1, '小船']],
  )
})

test('Runtime SQLite blobs remain marked in queries and table pages even when declared as text', async (t) => {
  const { run, svc, sql } = await setup(t)
  await sql(
    "CREATE TABLE mix(id INTEGER PRIMARY KEY, note TEXT); INSERT INTO mix VALUES (1,'ordinary'),(2,x'00FF')",
  )
  await run('catalog', { id })
  const query = await run('execute', { id, sql: "SELECT note, x'1234' AS content FROM mix", maxRows: 10 })
  assert.equal(query.results[0].fields[0].binary, true)
  assert.equal(query.results[0].fields[1].binary, true)
  const source = { table: 'mix', size: 10, offset: 0, filters: [], search: '' }
  const page = await run('browse', { id, ...source })
  assert.equal(page.fields[1].binary, true)
  const unsafe = await svc.request('exportTable', { ...options, source, expected: 2, columns: ['note'] })
  assert.equal(unsafe.ok, false)
  assert.match(unsafe.error!, /二进制/)
  const safe = await run('exportTable', { ...options, source, expected: 2, columns: ['id'] })
  assert.equal(safe?.rows, 2)
})
test('Cancelling an in-flight online backup does not publish a partial copy', async (t) => {
  const { svc, root, run, sql } = await setup(t)
  await sql(
    'CREATE TABLE documents (id INTEGER PRIMARY KEY, content BLOB); WITH RECURSIVE gen(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM gen WHERE n<50) INSERT INTO documents SELECT n,zeroblob(1048576) FROM gen',
  )
  const pending = svc.request('backup', { id })
  const status = await run('progress', { id })
  assert.equal(status?.kind, 'backup')
  for (let n = 0; n < 500; n++) {
    const p = await run('progress', { id })
    if (p?.total) break
    await pause(1)
  }
  await run('cancel', { id, taskId: status?.taskId })
  const res = await pending
  assert.equal(res.ok, false)
  assert.match(res.error!, /取消/)
  assert.deepEqual(readdirSync(join(root, 'exports')), [])
  assert.deepEqual(await sql('SELECT COUNT(*) FROM documents'), [[50]])
})
