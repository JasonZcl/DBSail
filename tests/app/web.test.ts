import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { startWeb } from '../../src/server/web/http'
import { spawnNode } from '../../src/server/bridge'
import { DEMO_ID, blankProfile } from '../../src/shared/model'

const root = () => mkdtempSync(join(tmpdir(), 'dbsail-web-'))
const clean = (dir: string) => rmSync(dir, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 })
const secret = () => randomBytes(32).toString('base64url')
test('Team mode requires credentials, same origin, scoped databases and author-only updates', async (t) => {
  const dir = root()
  const users = { alice: secret(), bob: secret() }
  const server = await startWeb({ root: dir, users, spawn: spawnNode })
  t.after(async () => {
    await server.close()
    clean(dir)
  })
  const api = (token: string, method: string, payload?: unknown, origin = server.origin) =>
    fetch(server.origin + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, Origin: origin },
      body: JSON.stringify({ method, payload }),
    })
  const request = async (token: string, method: string, payload?: unknown) =>
    (await api(token, method, payload)).json() as Promise<any>
  const ok = async (token: string, method: string, payload?: unknown) => {
    const res = await request(token, method, payload)
    assert.equal(res.ok, true, res.error)
    return res.data
  }
  assert.equal((await api('', 'init')).status, 401)
  assert.equal((await api(users.alice, 'init', null, 'https://example.test')).status, 403)
  const a = await ok(users.alice, 'init'),
    b = await ok(users.bob, 'init')
  assert.notEqual(a.namespace, b.namespace)
  assert.equal(a.mode, 'team')
  assert.equal(a.canSavePassword, false)
  assert.equal(a.profiles[0].file, 'sail-demo.db')
  for (const engine of [
    'redis',
    'mongodb',
    'oracle',
    'sqlserver',
    'seekdb',
    'oceanbase',
    'neo4j',
    'elasticsearch',
    'opensearch',
    'questdb',
  ] as const) {
    const disallowed = {
      ...blankProfile(engine),
      database: engine === 'redis' ? '0' : 'sailtest',
      user: 'sailapp',
    }
    for (const method of ['save', 'test']) {
      const refused = await request(users.alice, method, { profile: disallowed })
      assert.match(refused.error, /允许列表/)
    }
  }
  const profile = { ...blankProfile('sqlite'), name: 'test', file: 'user.db' }
  assert.equal(
    (await request(users.alice, 'save', { profile: { ...blankProfile('mysql'), database: 'test' } })).ok,
    false,
  )
  assert.equal(
    (await request(users.alice, 'save', { profile: { ...profile, file: '../demo.db' }, create: true })).ok,
    false,
  )
  const local = await ok(users.alice, 'save', { profile, create: true })
  assert.equal((await request(users.alice, 'save', { profile, create: true })).ok, false)
  assert.equal((await request(users.bob, 'connect', { id: local.id })).ok, false)
  const shared = await ok(users.alice, 'saveScript', {
    name: 'team',
    sql: 'SELECT 1',
    profileId: local.id,
    shared: true,
  })
  await ok(users.alice, 'saveScript', { name: 'mine', sql: 'SELECT 2', shared: false })
  assert.equal((await ok(users.bob, 'library')).length, 1)
  assert.equal(shared.profileId, undefined)
  assert.equal((await request(users.bob, 'saveScript', { ...shared, sql: 'SELECT 3' })).ok, false)
  assert.equal((await request(users.bob, 'deleteScript', { id: shared.id, shared: true })).ok, false)
  assert.equal(
    (await request(users.alice, 'saveScript', { ...shared, updated: 1, sql: 'SELECT 3' })).ok,
    false,
  )
  await ok(users.alice, 'connect', { id: local.id })
  const result = await ok(users.alice, 'execute', { id: local.id, sql: 'SELECT 42', maxRows: 1 })
  assert.equal(result.results[0].rows[0][0], 42)
  assert.equal((await ok(users.bob, 'history')).length, 0)
  assert.equal((await ok(users.alice, 'history')).length, 1)
  await ok(users.alice, 'clearHistory')
  await ok(users.alice, 'logout')
})
test('Refuse a network listener without explicit team and TLS configuration', async () => {
  const dir = root()
  try {
    await assert.rejects(startWeb({ root: dir, spawn: spawnNode, listen: '0.0.0.0' }), /HTTPS/)
    await assert.rejects(startWeb({ root: dir, spawn: spawnNode, users: { alice: 'demo' } }), /密钥/)
  } finally {
    clean(dir)
  }
})
test('A canceled long SQLite query releases its isolated worker and reconnects', async (t) => {
  const dir = root()
  const server = await startWeb({ root: dir, spawn: spawnNode })
  t.after(async () => {
    await server.close()
    clean(dir)
  })
  const token = server.url.split('#')[1]
  const run = async (method: string, payload: unknown) =>
    (
      await fetch(server.origin + '/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ method, payload }),
      })
    ).json() as Promise<any>
  const id = DEMO_ID
  assert.equal((await run('connect', { id })).ok, true)
  const query = run('execute', {
    id,
    sql: 'WITH RECURSIVE cnt(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM cnt WHERE n < 100000000) SELECT sum(n) FROM cnt',
    maxRows: 1,
    timeout: 10,
  })
  await new Promise((r) => setTimeout(r, 140))
  assert.equal((await run('cancel', { id })).ok, true)
  assert.equal((await query).code, 'DISCONNECTED')
  assert.equal((await run('connect', { id })).ok, true)
  const rows = await run('execute', { id, sql: 'SELECT COUNT(*) FROM orders', maxRows: 1 })
  assert.equal(rows.data.results[0].rows[0][0], 520)
  await run('transaction', { id, action: 'begin' })
  assert.equal((await run('connect', { id })).data.transaction, true)
  assert.equal((await run('transaction', { id, action: 'rollback' })).data, false)
  const reset = await run('resetDemo', null)
  assert.equal(reset.ok, true, reset.error)
  assert.equal(reset.data.tables.length, 10)
})

test('A web transaction belongs to one page until an explicit, non-replayable takeover', async (t) => {
  const dir = root()
  const server = await startWeb({ root: dir, spawn: spawnNode })
  t.after(async () => {
    await server.close()
    clean(dir)
  })
  const token = server.url.split('#')[1]
  const first: Record<string, string> = {},
    second: Record<string, string> = {}
  const request = async (page: Record<string, string> | undefined, method: string, payload?: unknown) => {
    const response = await fetch(server.origin + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ method, payload, transactions: page }),
    })
    const result = (await response.json()) as any
    if (page && result.ok && result.connection) {
      if (result.ticket) page[result.connection] = result.ticket
      else delete page[result.connection]
    }
    return result
  }
  const ok = async (page: Record<string, string>, method: string, payload?: unknown) => {
    const result = await request(page, method, payload)
    assert.equal(result.ok, true, result.error)
    return result.data
  }
  const id = DEMO_ID
  const query = (sql: string) => ({ id, sql, maxRows: 5 })
  await ok(first, 'connect', { id })
  await ok(second, 'connect', { id })
  const other = await ok(second, 'save', {
    profile: { ...blankProfile('sqlite'), file: 'other.db', name: '另一个工作区' },
    create: true,
  })
  await ok(second, 'connect', { id: other.id })
  await ok(first, 'transaction', { id, action: 'begin' })
  const tx = first[id]
  assert.ok(tx)
  const changes = query("UPDATE orders SET status='This page' WHERE id=1")
  assert.equal((await ok(first, 'execute', changes)).results[0].affected, 1)
  const check = query("SELECT COUNT(*) AS n FROM orders WHERE status='This page'")
  for (const [method, payload] of [
    ['execute', check],
    ['execute', changes],
    ['disconnect', { id }],
    ['resetDemo', null],
    ['catalog', { id }],
    ['transaction', { id, action: 'commit' }],
    ['transaction', { id, action: 'rollback' }],
    ['backup', { id }],
    ['compareRows', { source: other.id, target: id, table: 'orders', destination: 'orders' }],
    [
      'transfer',
      {
        source: id,
        target: other.id,
        table: 'orders',
        destination: 'orders',
        mapping: [{ from: 'id', to: 'id' }],
        limit: 2,
      },
    ],
    ['cancel', { id }],
  ] as const) {
    const denied = await request(second, method, payload)
    assert.equal(denied.code, 'TX_BUSY', method + ' ' + denied.error)
    assert.equal(denied.connection, id)
    assert.equal(denied.ticket, undefined)
    assert.equal(denied.resume, undefined)
  }
  assert.equal((await request(undefined, 'execute', changes)).code, 'TX_BUSY')
  await ok(second, 'transaction', { id: other.id, action: 'begin' })
  const challenge = await request(second, 'connect', { id })
  assert.equal(challenge.code, 'TX_BUSY')
  assert.ok(challenge.resume)
  assert.notEqual(challenge.resume, tx)
  assert.equal((await request(second, 'connect', { id, resume: challenge.resume, password: '' })).ok, false)
  assert.equal((await ok(first, 'execute', check)).results[0].rows[0][0], 1)
  const resumed = await ok(second, 'connect', { id, resume: challenge.resume })
  assert.equal(resumed.transaction, true)
  assert.ok(second[id] && second[id] !== tx)
  assert.equal((await request(first, 'connect', { id, resume: challenge.resume })).ok, false)
  assert.equal((await request(first, 'transaction', { id, action: 'commit' })).code, 'TX_BUSY')
  await ok(first, 'logout')
  assert.equal((await ok(second, 'execute', check)).results[0].rows[0][0], 1)
  await ok(second, 'transaction', { id, action: 'rollback' })
  assert.equal((await request(first, 'execute', changes)).code, 'TX_CHANGED')
  assert.equal((await ok(second, 'execute', check)).results[0].rows[0][0], 0)
  assert.equal((await ok(first, 'connect', { id })).transaction, false)
  assert.equal(first[id], undefined)
  await ok(first, 'transaction', { id, action: 'begin' })
  await ok(first, 'execute', changes)
  await ok(first, 'logout')
  // The first page's transaction has been rolled back. The second page's
  // unrelated connection and transaction are unaffected.
  assert.equal((await ok(second, 'catalog', { id: other.id })).transaction, true)
  await ok(second, 'connect', { id })
  assert.equal((await ok(second, 'execute', check)).results[0].rows[0][0], 0)
  await ok(second, 'transaction', { id: other.id, action: 'rollback' })
})

test('Team uploads are account-scoped and logout rolls back acknowledged but uncommitted rows', async (t) => {
  const dir = root()
  const users = { a: secret(), b: secret() }
  const server = await startWeb({ root: dir, users, spawn: spawnNode })
  t.after(async () => {
    await server.close()
    clean(dir)
  })
  async function request(who: keyof typeof users, method: string, payload?: unknown) {
    const res = await fetch(server.origin + '/api', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + users[who],
        Origin: server.origin,
      },
      body: JSON.stringify({ method, payload }),
    })
    return res.json() as Promise<{ ok: boolean; error?: string; data: any }>
  }
  const id = DEMO_ID
  const table = 'upload_test'
  const settings = { id, table, columns: ['id'], expected: 2 }
  const batch = { id, offset: 0, rows: [[1]] }
  const tokens = { a: '', b: '' }
  for (const who of ['a', 'b'] as const) {
    await request(who, 'connect', { id })
    const create = await request(who, 'execute', {
      id,
      sql: 'CREATE TABLE upload_test(id INTEGER PRIMARY KEY)',
      maxRows: 5,
      approved: true,
    })
    assert.ok(create.ok, create.error)
    await request(who, 'catalog', { id })
    const start = await request(who, 'beginImport', settings)
    assert.ok(start.ok, start.error)
    tokens[who] = start.data.token
  }
  assert.notEqual(tokens.a, tokens.b)
  assert.equal((await request('b', 'importBatch', { ...batch, token: tokens.a })).ok, false)
  assert.equal((await request('a', 'importBatch', { ...batch, token: tokens.a })).data, 1)
  assert.ok((await request('a', 'logout')).ok)
  assert.equal((await request('b', 'importBatch', { ...batch, token: tokens.b })).data, 1)
  assert.equal(
    (await request('b', 'importBatch', { ...batch, token: tokens.b, offset: 1, rows: [[2]] })).data,
    2,
  )
  assert.equal((await request('b', 'finishImport', { id, token: tokens.b, offset: 2 })).data, 2)
  await request('a', 'connect', { id })
  const verify = { id, sql: 'SELECT COUNT(*) FROM upload_test', maxRows: 1 }
  for (const who of ['a', 'b'] as const) {
    const r = await request(who, 'execute', verify)
    assert.ok(r.ok, r.error)
    assert.deepEqual(r.data.results[0].rows, [[who === 'a' ? 0 : 2]])
  }
})

test('Web requests can change language on existing workers without translating query data', async (t) => {
  const dir = root()
  const users = { alice: secret(), bob: secret() }
  const server = await startWeb({ root: dir, users, spawn: spawnNode })
  t.after(async () => {
    await server.close()
    clean(dir)
  })
  async function request(account: keyof typeof users, lang: string, method: string, payload: unknown) {
    const response = await fetch(server.origin + '/api', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: server.origin,
        Authorization: 'Bearer ' + users[account],
        'X-DBSail-Language': lang,
      },
      body: JSON.stringify({ method, payload }),
    })
    return (await response.json()) as any
  }
  const id = DEMO_ID
  await Promise.all(
    (['alice', 'bob'] as const).map(async (who) => {
      assert.equal((await request(who, 'zh-CN', 'connect', { id })).ok, true)
      for (const english of [who === 'alice', who === 'bob']) {
        const lang = english ? 'en' : 'zh-CN'
        const fail = await request(who, lang, 'execute', { id, sql: '-- comment only', maxRows: 5 })
        assert.equal(fail.error, english ? 'No executable SQL' : '没有可执行的 SQL')
        const echo = await request(who, lang, 'execute', { id, sql: "SELECT '文件' AS '帮助'", maxRows: 5 })
        assert.equal(echo.data.results[0].rows[0][0], '文件')
        assert.equal(echo.data.results[0].fields[0].name, '帮助')
        const auth = await request(who, lang, 'connect', { id: 'missing' })
        assert.match(auth.error, english ? /Connection not found/ : /找不到这个连接/)
      }
    }),
  )
})

test('Editing a source invalidates stale web requests before SQL, transfers and profile writes', async (t) => {
  const dir = root()
  const server = await startWeb({ root: dir, spawn: spawnNode })
  t.after(async () => {
    await server.close()
    clean(dir)
  })
  const request = (method: string, payload?: unknown, versions?: unknown) =>
    fetch(server.origin + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + server.url.split('#')[1] },
      body: JSON.stringify({ method, payload, versions, transactions: {} }),
    })
  const send = async (method: string, payload?: unknown, versions?: unknown) =>
    (await request(method, payload, versions)).json() as Promise<any>
  const created = await send('save', {
    profile: { ...blankProfile('sqlite'), file: 'old.db', name: 'first' },
    create: true,
  })
  assert.equal(created.ok, true, created.error)
  const profile = created.data
  const id = profile.id
  const old = (await send('init')).versions
  assert.ok(old[id])
  assert.equal(old[id], created.versions[id])
  assert.equal((await request('connect', { id }, { [id]: 'invalid' })).status, 400)
  const updated = await send('save', { profile: { ...profile, name: 'second' } }, old)
  assert.equal(updated.ok, true, updated.error)
  const current = updated.versions
  assert.notEqual(current[id], old[id])
  assert.equal((await send('connect', { id }, current)).ok, true)
  for (const [method, payload] of [
    ['connect', { id }],
    ['execute', { id, sql: 'CREATE TABLE wrong_target (id INTEGER)', maxRows: 1, approved: true }],
    ['transaction', { id, action: 'begin' }],
    ['disconnect', { id }],
    ['compareRows', { source: DEMO_ID, target: id, table: 'orders', destination: 'orders' }],
    [
      'transfer',
      {
        source: id,
        target: DEMO_ID,
        table: 'orders',
        destination: 'orders',
        mapping: [{ from: 'id', to: 'id' }],
        limit: 2,
      },
    ],
    ['save', { profile }],
    ['remove', { id }],
  ] as const) {
    const stale = await send(method, payload, old)
    assert.equal(stale.code, 'SOURCE_CHANGED', method + ' ' + stale.error)
    assert.equal(stale.connection, id)
    assert.equal(stale.versions, undefined)
  }
  const verified = await send(
    'execute',
    { id, sql: "SELECT count(*) FROM sqlite_master WHERE name='wrong_target'", maxRows: 1 },
    current,
  )
  assert.equal(verified.ok, true, verified.error)
  assert.deepEqual(verified.data.results[0].rows, [[0]])
  assert.equal((await send('remove', { id }, current)).ok, true)
  assert.equal((await send('connect', { id }, current)).code, 'SOURCE_CHANGED')
})
