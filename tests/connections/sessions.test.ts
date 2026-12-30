import { external, enterprise } from '../fixtures/instances'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { DEMO_ID, isPg, blankProfile, type Profile, type QueryReply } from '../../src/shared/model'
import { Service } from '../../src/server/service'
import { productionTarget } from '../../src/shared/connections/production'
import { spawnNode } from '../../src/server/bridge'

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-sessions-'))
  const svc = new Service({
    root,
    shared: join(root, 'team'),
    user: 'test',
    mode: 'desktop',
    spawn: spawnNode,
    vault: {
      available: () => true,
      encrypt: async () => 'simulated-secret',
      decrypt: async () => 'non-sensitive-test',
    },
  })
  return {
    svc,
    async close() {
      await svc.close()
      rmSync(root, { force: true, recursive: true, maxRetries: 12, retryDelay: 120 })
    },
  }
}

test('Session-only credentials stay separate from remembered credentials and never follow a destination change', async (t) => {
  const { svc, close } = setup()
  t.after(close)
  const profile = blankProfile('postgres')
  const transient = await svc.request('save', { profile, password: 'non-sensitive-test' })
  assert.equal(transient.ok, true)
  const p = transient.data as Profile
  assert.equal(p.hasPassword, true)
  assert.equal(p.remembered, false)
  assert.equal(JSON.stringify(transient).includes('non-sensitive-test'), false)
  const remembered = await svc.request('save', { profile: p, remember: true })
  assert.equal((remembered.data as Profile).remembered, true)
  const edited = await svc.request('save', { profile: { ...p, host: 'new.example.test' }, remember: true })
  assert.equal((edited.data as Profile).hasPassword, false)
  assert.equal((edited.data as Profile).remembered, false)
})

for (const input of [...external, ...enterprise])
  test(
    input.profile.engine + ' · cancel long queries, rollback and immediately reuse connection',
    async (t) => {
      const { svc, close } = setup()
      t.after(close)
      const p = await svc.request('save', input)
      assert.equal(p.ok, true, p.error)
      const { id, engine } = p.data as Profile
      const connected = await svc.request('connect', { id })
      assert.equal(connected.ok, true, connected.error)
      const execute = (sql: string) => svc.request('execute', { id, sql, maxRows: 1, timeout: 10 })
      const transaction = (action: 'begin' | 'rollback') => svc.request('transaction', { id, action })
      assert.equal((await transaction('begin')).ok, true)
      const task = execute(
        engine === 'oracle'
          ? 'SELECT SUM(SQRT(LEVEL)) FROM dual CONNECT BY LEVEL <= 5000000'
          : engine === 'sqlserver'
            ? "WAITFOR DELAY '00:00:06'"
            : isPg(engine)
              ? 'SELECT pg_sleep(6)'
              : 'SELECT SLEEP(6)',
      )
      await wait(180)
      assert.equal((await svc.request('cancel', { id })).ok, true)
      const response = await task
      assert.equal(response.ok, false)
      assert.match(response.error ?? '', /取消/)
      const restored = await transaction('rollback')
      assert.equal(restored.ok, true, restored.error)
      const next = await execute(engine === 'oracle' ? 'SELECT 42 FROM dual' : 'SELECT 42')
      assert.equal(next.ok, true, next.error)
      assert.equal(Number((next.data as QueryReply).results[0].rows[0][0]), 42)
    },
  )

test('Concurrent windows never overwrite a session still being initialized', async (t) => {
  const { svc, close } = setup()
  t.after(close)
  const open = svc.request('connect', { id: DEMO_ID })
  for (const m of ['connect', 'disconnect', 'resetDemo', 'catalog'] as const) {
    const packet = await svc.request(m, m === 'resetDemo' ? undefined : { id: DEMO_ID })
    assert.equal(packet.ok, false)
    assert.match(packet.error!, /正在连接或保存配置/)
  }
  assert.equal((await open).ok, true)
  assert.equal((await svc.request('catalog', { id: DEMO_ID })).ok, true)
  assert.equal((await svc.request('disconnect', { id: DEMO_ID })).ok, true)
})
test('Logout during vault access cannot spawn a worker or write new credentials', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-logout-'))
  let unlock!: (value: string) => void
  const vault = new Promise<string>((resolve) => {
    unlock = resolve
  })
  let spawned = 0
  const svc = new Service({
    root,
    shared: join(root, 'team'),
    user: 'test',
    mode: 'desktop',
    vault: {
      available: () => true,
      encrypt: async (p) => (p === 'first' ? 'secret' : vault),
      decrypt: () => vault,
    },
    spawn: () => {
      spawned++
      throw new Error('unexpected worker')
    },
  })
  t.after(async () => {
    await svc.close()
    rmSync(root, { force: true, recursive: true, maxRetries: 10, retryDelay: 120 })
  })
  const profile = blankProfile('postgres')
  const saved = await svc.request('save', { profile, password: 'first', remember: true })
  const id = (saved.data as Profile).id
  const current = svc.request('connect', { id })
  const test = svc.request('test', { profile: saved.data })
  const added = svc.request('save', { profile, password: 'later', remember: true })
  const edit = await svc.request('save', { profile: { ...profile, id, name: 'edit' } })
  assert.match(edit.error!, /正在连接或保存配置/)
  await svc.close()
  unlock('test')
  for (const packet of await Promise.all([current, test, added])) {
    assert.equal(packet.ok, false)
    assert.match(packet.error!, /已经关闭/)
  }
  assert.equal(spawned, 0)
  assert.equal(JSON.parse(readFileSync(join(root, 'connections.json'), 'utf8')).length, 1)
})

if (process.env.DBSAIL_SCOPE_TEST === '1')
  for (const input of external) {
    test(
      input.profile.engine +
        ' opens another database in a new session and preserves the original transaction',
      async (t) => {
        assert.equal(input.profile.host, '127.0.0.1')
        const { svc, close } = setup()
        t.after(close)
        const source = await svc.request('save', {
          ...input,
          remember: false,
          profile: { ...input.profile, env: 'prod' },
        })
        const p = source.data as Profile
        const pg = isPg(p.engine)
        assert.ok((await svc.request('connect', { id: p.id })).ok)
        const original = { id: p.id, database: p.database, schema: p.schema, name: 'second', remember: false }
        assert.equal((await svc.request('sibling', original)).ok, false)
        const sibling = {
          ...original,
          database: pg ? 'postgres' : 'information_schema',
          schema: pg ? 'public' : '',
        }
        assert.equal((await svc.request('sibling', { ...sibling, host: 'new.example.test' })).ok, false)
        const tx = await svc.request('transaction', { id: p.id, action: 'begin' })
        assert.equal(tx.ok, true, tx.error)
        const result = await svc.request('sibling', sibling)
        assert.equal(result.ok, true, result.error)
        const next = result.data as Profile
        assert.notEqual(next.id, p.id)
        assert.equal(next.env, 'prod')
        assert.equal(next.user, p.user)
        assert.equal(next.host, p.host)
        assert.equal(next.port, p.port)
        assert.equal(next.remembered, false)
        if (input.password) assert.equal(next.hasPassword, true)
        const conn = await svc.request('connect', { id: next.id })
        assert.ok(conn.ok, conn.error)
        for (const profile of [p, next]) {
          const qry = await svc.request('execute', {
            id: profile.id,
            sql: pg ? 'SELECT current_database()' : 'SELECT DATABASE()',
            maxRows: 1,
          })
          assert.equal(qry.ok, true, qry.error)
          assert.equal((qry.data as QueryReply).results[0].rows[0][0], profile.database)
          assert.equal((qry.data as QueryReply).transaction, profile === p)
        }
        const wrongCommit = await svc.request('transaction', {
          id: p.id,
          action: 'commit',
          confirmedTarget: productionTarget(next),
        })
        assert.equal(wrongCommit.ok, false)
        assert.match(wrongCommit.error!, /生产环境目标/)
        assert.ok((await svc.request('transaction', { id: p.id, action: 'rollback' })).ok)
        const write = { id: p.id, sql: 'UPDATE dbsail_unconfirmed SET col=0', maxRows: 1, approved: true }
        for (const confirmedTarget of [undefined, productionTarget(next)]) {
          const blocked = await svc.request('execute', { ...write, confirmedTarget })
          assert.equal(blocked.ok, false)
          assert.match(blocked.error!, /生产环境目标/)
        }
        if (pg) {
          const schema = 'sail_schema_' + randomBytes(6).toString('hex')
          const exec = async (profile: Profile, sql: string) => {
            const result = await svc.request('execute', {
              id: profile.id,
              confirmedTarget: productionTarget(profile),
              sql,
              maxRows: 10,
              approved: true,
              history: false,
            })
            assert.equal(result.ok, true, result.error)
            const first = (result.data as QueryReply).results[0]
            assert.ifError(first.error)
            return first.rows
          }
          await exec(p, 'CREATE SCHEMA ' + schema)
          try {
            const other = await svc.request('sibling', { ...original, schema })
            assert.equal(other.ok, true, other.error)
            const id = (other.data as Profile).id
            assert.equal((await svc.request('connect', { id })).ok, true)
            assert.deepEqual(await exec(other.data as Profile, 'SELECT current_schema()'), [[schema]])
            assert.deepEqual(await exec(p, 'SELECT current_schema()'), [[p.schema || 'public']])
            const active = other.data as Profile
            await exec(active, 'CREATE TEMP TABLE approval_test(id INTEGER)')
            await exec(active, 'INSERT INTO approval_test VALUES(1)')
            const cte = 'WITH removed AS (DELETE FROM approval_test RETURNING id) SELECT * FROM removed'
            const wrong = await svc.request('execute', {
              id,
              sql: cte,
              maxRows: 5,
              approved: true,
              confirmedTarget: productionTarget(p),
            })
            assert.equal(wrong.ok, false)
            assert.match(wrong.error!, /生产环境目标/)
            assert.deepEqual(await exec(active, 'SELECT id FROM approval_test'), [[1]])
            assert.deepEqual(await exec(active, cte), [[1]])
            assert.deepEqual(await exec(active, 'SELECT id FROM approval_test'), [])
            assert.ok((await svc.request('disconnect', { id })).ok)
          } finally {
            await exec(p, 'DROP SCHEMA ' + schema)
          }
        }
      },
    )
  }

for (const input of [{ profile: blankProfile('sqlite'), password: '' }, ...external]) {
  const { engine } = input.profile
  test(engine + ' · web takeover preserves and safely ends an errored manual transaction', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'dbsail-page-'))
    const svc = new Service({
      root,
      shared: join(root, 'shared'),
      user: 'test',
      mode: 'local',
      spawn: spawnNode,
    })
    t.after(async () => {
      await svc.close()
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
    })
    const first: Record<string, string> = {},
      second: Record<string, string> = {}
    const id = engine === 'sqlite' ? DEMO_ID : ((await svc.request('save', input, first)).data as Profile).id
    const run = (sql: string, page = first) => svc.request('execute', { id, sql, maxRows: 1 }, page)
    assert.equal((await svc.request('connect', { id }, first)).ok, true)
    const deferred = engine === 'sqlite' || engine === 'postgres'
    if (deferred) {
      const defs = await run(
        'CREATE TEMP TABLE page_parent(id INTEGER PRIMARY KEY);' +
          'CREATE TEMP TABLE page_child(id INTEGER REFERENCES page_parent(id) DEFERRABLE INITIALLY DEFERRED);',
      )
      for (const result of (defs.data as QueryReply).results) assert.ifError(result.error)
    }
    const opening = svc.request('transaction', { id, action: 'begin' }, first)
    const keepOtherPage = svc.closePage(second)
    assert.ok(keepOtherPage, 'Logout from a second page must not close a pending BEGIN')
    assert.deepEqual(await keepOtherPage, [])
    const begun = await opening
    assert.ok(begun.ticket)
    first[id] = begun.ticket
    assert.equal((await svc.request('transaction', { id, action: 'begin' }, first)).ok, false)
    assert.equal((await svc.request('connect', { id }, second)).code, 'TX_BUSY')
    if (deferred) {
      const insert = await run('INSERT INTO page_child VALUES(1)')
      assert.ifError((insert.data as QueryReply).results[0].error)
      assert.equal((await svc.request('transaction', { id, action: 'commit' }, first)).ok, false)
    } else {
      const invalid = await run('SELECT no_such_column_for_dbsail')
      assert.ok((invalid.data as QueryReply).results[0].error)
    }
    const blocked = await run('SELECT 10')
    assert.equal(blocked.ok, false, 'Failed transaction must not fall through to autocommit')
    assert.equal(blocked.code, 'TX_FAILED')
    assert.match(blocked.error!, /回滚/)
    const conflict = await svc.request('connect', { id }, second)
    assert.ok(conflict.resume)
    const recovered = await svc.request('connect', { id, resume: conflict.resume }, second)
    assert.equal(recovered.ok, true, recovered.error)
    assert.equal((recovered.data as { needsRollback: boolean }).needsRollback, true)
    assert.ok(recovered.ticket)
    second[id] = recovered.ticket
    assert.equal((await run('SELECT 11', second)).ok, false)
    assert.equal((await svc.request('transaction', { id, action: 'rollback' }, second)).ok, true)
    delete second[id]
    const next = await run(deferred ? 'SELECT COUNT(*) FROM page_child' : 'SELECT 0', second)
    assert.equal(Number((next.data as QueryReply).results[0].rows[0][0]), 0)
    if (engine === 'postgres') {
      const table = 'page_view_' + randomBytes(7).toString('hex')
      const tx = await svc.request('transaction', { id, action: 'begin' }, second)
      assert.ok(tx.ticket)
      second[id] = tx.ticket
      const view = await run('CREATE VIEW ' + table + ' AS SELECT 1 / (random()*0)::int AS n', second)
      assert.ifError((view.data as QueryReply).results[0].error)
      await svc.request('catalog', { id }, second)
      const browse = await svc.request(
        'browse',
        { id, table, search: '', filters: [], size: 5, offset: 0 },
        second,
      )
      assert.equal(browse.code, 'TX_FAILED', browse.error)
      const conflict = await svc.request('connect', { id }, {})
      assert.ok(conflict.resume)
      const resume = await svc.request('connect', { id, resume: conflict.resume }, {})
      assert.equal((resume.data as { needsRollback: boolean }).needsRollback, true)
      assert.ok(resume.ticket)
      assert.equal(
        (await svc.request('transaction', { id, action: 'rollback' }, { [id]: resume.ticket })).ok,
        true,
      )
    }
  })
}

for (const input of external.filter(({ profile }) => ['mysql', 'mariadb'].includes(profile.engine))) {
  test(
    input.profile.engine + ' · expired idle sessions are discarded before explicit reconnect',
    async (t) => {
      const { svc, close } = setup()
      t.after(close)
      const saved = await svc.request('save', input)
      assert.ok(saved.ok, saved.error)
      const { id } = saved.data as Profile
      const connect = () => svc.request('connect', { id })
      const execute = (sql: string) => svc.request('execute', { id, sql, maxRows: 1, approved: true })
      assert.ok((await connect()).ok)
      const idle = await execute('SET SESSION wait_timeout = 1')
      assert.ok(idle.ok, idle.error)
      assert.ifError((idle.data as QueryReply).results[0].error)
      await wait(2200)
      const lost = await execute('SELECT 1')
      assert.equal(lost.code, 'DISCONNECTED')
      const resumed = await connect()
      assert.ok(resumed.ok, resumed.error)
      assert.deepEqual(((await execute('SELECT 42')).data as QueryReply).results[0].rows, [[42]])
    },
  )
}
