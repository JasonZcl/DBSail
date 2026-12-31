import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalWeb } from '../../src/desktop/localWeb'
import { productionTarget } from '../../src/shared/connections/production'
import { spawnNode } from '../../src/server/bridge'
import { Service } from '../../src/server/service'
import { startWeb } from '../../src/server/web/http'
import {
  blankProfile,
  type Info,
  type ResponsePacket,
  type Method,
  type Output,
  type Params,
} from '../../src/shared/model'

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-linked-'))
  let opened = ''
  const vault = {
    available: () => true,
    encrypt: async (value: string) => {
      assert.equal(value, 'local-fixture-only')
      return 'sealed'
    },
    decrypt: async (value: string) => {
      assert.equal(value, 'sealed')
      return 'local-fixture-only'
    },
  }
  const desktop = new Service({
    root: join(root, 'workspace'),
    shared: join(root, 'shared'),
    mode: 'desktop',
    user: 'local',
    spawn: spawnNode,
    vault,
  })
  const local = new LocalWeb(root, desktop, spawnNode, async (url) => {
    opened = url
  })
  const web = async (method: Method, payload?: unknown, versions?: Record<string, string>, url = opened) => {
    const { origin, hash } = new URL(url)
    const result = await fetch(origin + '/api', {
      method: 'POST',
      headers: {
        connection: 'close',
        origin,
        authorization: 'Bearer ' + hash.slice(1),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ method, payload, versions }),
    })
    return (await result.json()) as ResponsePacket
  }
  async function call<M extends Method>(client: 'desktop' | 'browser', method: M, payload?: Params<M>) {
    const reply = client === 'desktop' ? await desktop.request(method, payload) : await web(method, payload)
    assert.ok(reply.ok, method + ' ' + reply.error)
    return reply.data as Output<M>
  }
  t.after(async () => {
    await local.close()
    await desktop.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 })
  })
  return { root, local, desktop, web, call, address: () => opened }
}
test('Linked clients use the same connection records, independent sessions, drafts and history', async (t) => {
  const { root, local, desktop, web, call, address } = setup(t)
  const profile = await call('desktop', 'save', {
    profile: { ...blankProfile('sqlite'), file: join(root, 'Orders.db'), name: 'Local orders' },
    create: true,
  })
  const id = profile.id
  const status = await local.command('open')
  assert.equal(status.linked, true)
  assert.ok(!JSON.stringify(status).includes(new URL(address()).hash.slice(1)))
  const before = await web('init')
  const info = before.data as Info
  assert.equal(info.linked, true)
  assert.equal(info.profiles[1].file, 'Orders.db')
  assert.ok(!JSON.stringify(info).includes(root.split('\\').at(-1)!))
  assert.deepEqual(await call('browser', 'syncProfiles', { revision: info.revision! }), {
    revision: info.revision,
  })
  await call('desktop', 'connect', { id })
  await call('browser', 'connect', { id })
  const write = (sql: string) => call('desktop', 'execute', { id, sql, maxRows: 20, approved: true })
  assert.ifError((await write('create table orders(n int)')).results[0].error)
  await call('desktop', 'transaction', { id, action: 'begin' })
  assert.ifError((await write('insert into orders values (1)')).results[0].error)
  assert.equal((await web('remove', { id })).ok, false)
  const count = async () =>
    (await call('browser', 'execute', { id, sql: 'select count(*) from orders', maxRows: 20 })).results[0]
      .rows[0][0]
  assert.equal(Number(await count()), 0)
  await call('desktop', 'transaction', { id, action: 'commit' })
  assert.equal(Number(await count()), 1)
  assert.equal((await call('browser', 'history')).length, 2)
  assert.ok((await call('desktop', 'history')).every((x) => !x.sql.includes('count(')))
  await call('browser', 'transaction', { id, action: 'begin' })
  assert.equal((await desktop.request('save', { profile })).ok, false)
  assert.equal((await local.command('status')).transactions, 1)
  await assert.rejects(local.command('stop'), /事务/)
  await call('browser', 'transaction', { id, action: 'rollback' })
  const updated = await call('browser', 'save', { profile: { ...info.profiles[1], name: 'Updated' } })
  assert.equal(updated.file, 'Orders.db')
  const sync = await call('desktop', 'syncProfiles', { revision: info.revision! })
  assert.equal(sync.profiles![1].name, 'Updated')
  assert.equal(sync.profiles![1].file, profile.file)
  assert.equal((await desktop.request('connect', { id }, undefined, before.versions)).code, 'SOURCE_CHANGED')
  assert.equal((await web('save', { profile: info.profiles[1] }, before.versions)).code, 'SOURCE_CHANGED')
  assert.equal((await web('save', { profile: { ...updated, file: 'another.db' } })).ok, false)
  assert.equal((await web('save', { profile: { ...updated, id: '', file: profile.file } })).ok, false)
  await call('desktop', 'organize', { id, group: 'order-group', pinned: true })
  const browserSync = await call('browser', 'syncProfiles', { revision: sync.revision })
  assert.equal(browserSync.profiles![1].group, 'order-group')
  assert.equal(browserSync.versions![id], sync.versions![id])
  await call('browser', 'remove', { id })
  assert.equal((await call('desktop', 'init')).profiles.length, 1)
  assert.ok(existsSync(profile.file))
})
test('DuckDB is writable from both clients using isolated channels in one worker', async (t) => {
  const { call, local } = setup(t)
  await local.command('open')
  const { id } = await call('browser', 'save', {
    profile: { ...blankProfile('duckdb'), file: 'two.duckdb' },
    create: true,
  })
  await call('browser', 'connect', { id })
  await call('desktop', 'connect', { id })
  const result = await call('desktop', 'execute', {
    id,
    sql: 'create table reports as select 24 as v',
    maxRows: 20,
    approved: true,
  })
  assert.ifError(result.results[0].error)
  const read = await call('browser', 'execute', { id, sql: 'select v from reports', maxRows: 20 })
  assert.equal(read.results[0].rows[0][0], 24)
  await call('desktop', 'disconnect', { id })
  assert.equal(
    (await call('browser', 'execute', { id, sql: 'select v from reports', maxRows: 20 })).results[0]
      .rows[0][0],
    24,
  )
})
test('Switching modes retains legacy profiles, rotates access, and never grants a standalone service desktop access', async (t) => {
  const { root, local, desktop, call, address, web } = setup(t)
  await local.command('independent')
  const original = await local.command('open')
  const oldLink = address()
  const legacy = await call('browser', 'save', {
    profile: { ...blankProfile('sqlite'), file: 'legacy.db' },
    create: true,
  })
  assert.equal((await call('desktop', 'init')).profiles.length, 1)
  await assert.rejects(local.command('sync'))
  await local.command('stop')
  await local.command('sync')
  const second = await local.command('open')
  assert.equal(second.origin, original.origin)
  assert.notEqual(address(), oldLink)
  assert.equal((await web('init', undefined, undefined, oldLink)).ok, false)
  assert.equal(second.legacy, 1)
  assert.equal((await call('browser', 'init')).profiles.length, 1)
  assert.deepEqual((await local.command('merge')).merged, { added: 1, duplicates: 0, skipped: 0 })
  assert.deepEqual((await local.command('merge')).merged, { added: 0, duplicates: 1, skipped: 0 })
  const migrated = (await call('desktop', 'init')).profiles[1]
  assert.notEqual(migrated.id, legacy.id)
  assert.equal((await call('browser', 'init')).profiles[1].id, migrated.id)
  await call('desktop', 'connect', { id: migrated.id })
  await call('desktop', 'disconnect', { id: migrated.id })
  const remote = await call('browser', 'save', {
    profile: blankProfile('postgres'),
    password: 'local-fixture-only',
    remember: true,
  })
  assert.ok(remote.remembered)
  const stored = readFileSync(join(root, 'workspace', 'connections.json'), 'utf8')
  assert.ok(!stored.includes('local-fixture-only'))
  assert.ok(stored.includes('sealed'))
  assert.doesNotMatch(JSON.stringify(await web('init')), /local-fixture-only|sealed/)
  const renamed = await call('desktop', 'save', {
    profile: { ...remote, name: 'desktop edit' },
    remember: true,
  })
  assert.ok(renamed.remembered)
  const moved = await call('browser', 'save', {
    profile: { ...renamed, host: 'other.invalid' },
    remember: true,
  })
  assert.equal(moved.remembered, false)
  assert.equal(moved.hasPassword, false)
  const standalone = await startWeb({ root: join(root, 'solo'), spawn: spawnNode })
  try {
    const solo = (await web('init', undefined, undefined, standalone.url)).data as Info
    assert.equal(solo.linked, false)
    assert.equal(solo.profiles.length, 1)
    assert.equal(solo.canSavePassword, false)
  } finally {
    await standalone.close()
  }
  await assert.rejects(
    startWeb({ root, spawn: spawnNode, users: { one: 'x'.repeat(32) }, directory: desktop.localDirectory() }),
  )
  await local.command('stop')
  await local.command('independent')
  await local.command('open')
  assert.equal((await call('browser', 'init')).profiles[1].id, legacy.id)
})
test('A restarted browser invalidates old transaction state even when the desktop list is unchanged', async (t) => {
  const { root, local, call } = setup(t)
  const p = await call('desktop', 'save', {
    profile: { ...blankProfile('sqlite'), file: join(root, 'restart.db') },
    create: true,
  })
  await local.command('open')
  const { revision, sessionId } = await call('browser', 'init')
  await local.command('stop')
  await local.command('open')
  const sync = await call('browser', 'syncProfiles', { revision: revision!, sessionId })
  assert.equal(sync.revision, revision)
  assert.notEqual(sync.sessionId, sessionId)
  assert.equal(sync.profiles?.[1].id, p.id)
  assert.deepEqual(
    await call('browser', 'syncProfiles', { revision: sync.revision, sessionId: sync.sessionId }),
    { revision },
  )
})
test('Paired profiles conceal SSH key paths, reject browser tunnel replacement and distinguish same-name files', async (t) => {
  const { root, local, call, web } = setup(t)
  await local.command('open')
  const ssh = await call('desktop', 'save', {
    profile: {
      ...blankProfile('postgres'),
      name: 'Tunnel',
      env: 'prod',
      ssh: {
        host: 'ssh.invalid',
        port: 22,
        user: 'test',
        auth: 'key',
        keyFile: join(root, 'private-fixture'),
        fingerprint: 'SHA256:' + 'A'.repeat(43),
      },
    },
  })
  const visible = (await call('browser', 'init')).profiles[1]
  assert.equal(visible.managed, 'desktop')
  assert.equal(visible.managedSSH, 'key')
  assert.equal(visible.ssh, undefined)
  assert.ok(!JSON.stringify(visible).includes('private-fixture'))
  // A correct browser confirmation reaches the session check. A mismatched
  // one stops before the worker, with no real network access in this test.
  const sql = { id: ssh.id, sql: 'DELETE FROM test', maxRows: 1, approved: true }
  assert.equal(
    (await web('execute', { ...sql, confirmedTarget: productionTarget(visible) })).code,
    'DISCONNECTED',
  )
  assert.notEqual(
    (
      await web('execute', {
        ...sql,
        confirmedTarget: productionTarget({ ...visible, host: 'changed.invalid' }),
      })
    ).code,
    'DISCONNECTED',
  )
  assert.equal((await web('save', { profile: visible })).ok, false)
  assert.equal((await web('test', { profile: ssh })).ok, false)
  assert.equal((await web('remove', { id: ssh.id })).ok, false)
  const p = await call('desktop', 'save', {
    profile: { ...blankProfile('sqlite'), file: join(root, 'same.db') },
    create: true,
  })
  const before = (await call('browser', 'init')).profiles[2]
  mkdirSync(join(root, 'other'))
  const moved = await call('desktop', 'save', {
    profile: { ...p, file: join(root, 'other', 'same.db') },
    create: true,
  })
  const current = (await call('browser', 'init')).profiles[2]
  assert.equal(current.file, before.file)
  assert.notEqual(current.binding, before.binding)
  assert.equal(current.binding, moved.binding)
  const named = await call('browser', 'save', { profile: { ...current, name: 'Renamed' } })
  assert.equal(current.binding, named.binding)
})
