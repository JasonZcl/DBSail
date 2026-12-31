import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { startWeb } from '../../src/server/web/http'
import { spawnNode } from '../../src/server/bridge'
import { productionTarget } from '../../src/shared/connections/production'
import {
  DEMO_ID,
  blankProfile,
  type Method,
  type Params,
  type Output,
  type ResponsePacket,
} from '../../src/shared/model'

const key = () => randomBytes(32).toString('base64url')
async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-policy-'))
  const users = { owner: key(), reader: key(), author: key(), reviewer: key() }
  const options = { root, users, admins: ['owner'], hosts: ['db.invalid:5432'], spawn: spawnNode }
  let server = await startWeb(options)
  const restart = async () => {
    await server.close()
    server = await startWeb(options)
  }
  t.after(async () => {
    await server.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 120 })
  })
  async function raw(token: string, method: Method, payload?: unknown) {
    const res = await fetch(server.origin + '/api', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: 'Bearer ' + token,
        origin: server.origin,
      },
      body: JSON.stringify({ method, payload }),
    })
    const reply = (await res.json()) as ResponsePacket
    return { ...reply, status: res.status }
  }
  async function ok<M extends Method>(token: string, method: M, payload?: Params<M>) {
    const reply = await raw(token, method, payload)
    assert.ok(reply.ok, method + ' ' + reply.error)
    return reply.data as Output<M>
  }
  await ok(users.owner, 'teamAccount', { action: 'role', name: 'reader', role: 'viewer' })
  await ok(users.owner, 'teamAccount', { action: 'role', name: 'reviewer', role: 'reviewer' })
  return { raw, ok, restart, ...users }
}

test('Team access checks apply on the server, across restarts and to generated access keys', async (t) => {
  const { raw, ok, restart, owner, reader, author, reviewer } = await setup(t)
  for (const token of [reader, author, reviewer]) {
    assert.equal((await raw(token, 'teamAudit', {})).code, 'FORBIDDEN')
    assert.equal(
      (await raw(token, 'teamAccount', { action: 'role', name: 'author', role: 'admin' })).code,
      'FORBIDDEN',
    )
    assert.equal((await ok(token, 'teamOverview')).members.length, 0)
  }
  assert.equal((await raw(owner, 'teamAccount', { action: 'disable', name: 'owner' })).ok, false)
  const { key } = await ok(owner, 'teamAccount', { action: 'create', name: 'north', role: 'viewer' })
  assert.ok(key)
  assert.equal((await ok(key, 'init')).membership?.role, 'viewer')
  assert.equal((await ok(key, 'init')).profiles[0].readOnly, true)
  const id = DEMO_ID
  await ok(key, 'connect', { id })
  assert.ok((await ok(key, 'execute', { id, maxRows: 1, sql: 'select 31' })).results[0].rows.length)
  assert.equal(
    (await raw(key, 'execute', { id, maxRows: 1, sql: 'delete from orders', approved: true })).code,
    'FORBIDDEN',
  )
  assert.equal(
    (await raw(key, 'saveScript', { name: 'write', sql: 'select 1', shared: true })).code,
    'FORBIDDEN',
  )
  assert.equal(
    (await raw(key, 'save', { profile: { ...blankProfile('sqlite'), file: 'blocked.db' }, create: true }))
      .code,
    'FORBIDDEN',
  )
  const previous = await ok(key, 'init')
  await ok(owner, 'teamAccount', { action: 'role', name: 'north', role: 'member' })
  const refreshed = await ok(key, 'syncProfiles', { revision: previous.revision! })
  assert.equal(refreshed.membership?.role, 'member')
  assert.notEqual(refreshed.sessionId, previous.sessionId)
  assert.equal(refreshed.profiles?.[0].readOnly, false)
  const rotated = await ok(owner, 'teamAccount', { action: 'rotate', name: 'north' })
  assert.ok(rotated.key)
  assert.equal((await raw(key, 'init')).status, 401)
  await restart()
  assert.equal((await ok(rotated.key, 'init')).membership?.role, 'member')
  await ok(owner, 'teamAccount', { action: 'disable', name: 'north' })
  assert.equal((await raw(rotated.key, 'init')).status, 401)
  assert.doesNotMatch(JSON.stringify(await ok(owner, 'teamOverview')), new RegExp(key + '|' + rotated.key))
})
test('Published data sources are scoped, password-free and revocable; personal endpoints cannot bypass them', async (t) => {
  const { owner, reader, author, reviewer, raw, ok } = await setup(t)
  const profile = { ...blankProfile('postgres'), name: 'shared PG', host: 'db.invalid', env: 'prod' as const }
  const p = await ok(owner, 'save', { profile, password: 'fake-password-do-not-export' })
  const before = await ok(reader, 'init')
  const a = { source: p.id, audience: ['reader', 'author'], useLogin: true }
  await ok(owner, 'teamPublish', a)
  const updated = await ok(reader, 'syncProfiles', { revision: before.revision! })
  const shared = updated.profiles![1]
  assert.equal(shared.managed, 'team')
  assert.equal(shared.user, 'reader')
  assert.ok(shared.readOnly)
  assert.equal(shared.hasPassword, false)
  assert.equal((await ok(reviewer, 'init')).profiles.length, 1)
  const editor = (await ok(author, 'init')).profiles[1]
  assert.equal(editor.readOnly, false)
  assert.equal(editor.user, 'author')
  assert.doesNotMatch(JSON.stringify(await ok(owner, 'teamOverview')), /fake-password-do-not-export/)
  for (const method of ['test', 'save'] as const) {
    assert.equal((await raw(author, method, { profile: { ...profile, env: 'dev' } })).code, 'FORBIDDEN')
    assert.equal((await raw(author, method, { profile: { ...editor, env: 'dev' } })).code, 'FORBIDDEN')
  }
  assert.equal((await raw(author, 'remove', { id: shared.id })).code, 'FORBIDDEN')
  assert.equal((await raw(author, 'organize', { id: shared.id, pinned: true })).code, 'FORBIDDEN')
  assert.equal((await raw(author, 'teamPublish', a)).code, 'FORBIDDEN')
  assert.equal((await raw(owner, 'teamPublish', a)).ok, false)
  const proposal = {
    id: editor.id,
    sql: 'UPDATE sample SET n = 4',
    approved: true,
    maxRows: 1,
    confirmedTarget: productionTarget(editor),
    requestReview: true,
  }
  assert.equal((await raw(author, 'execute', proposal)).code, 'APPROVAL_PENDING')
  const original = (await ok(owner, 'teamOverview')).sources[0]
  await ok(owner, 'teamPublish', { ...a, updated: original.updated, audience: ['reader'] })
  assert.equal((await ok(author, 'init')).profiles.length, 1)
  assert.equal((await ok(author, 'teamOverview')).approvals[0].state, 'cancelled')
  const next = (await ok(owner, 'teamOverview')).sources[0]
  assert.equal((await raw(owner, 'teamRevoke', { id: shared.id, updated: original.updated })).ok, false)
  await ok(owner, 'teamRevoke', { id: shared.id, updated: next.updated })
  assert.equal((await ok(reader, 'init')).profiles.length, 1)
  assert.equal((await raw(reader, 'connect', { id: shared.id })).ok, false)
})
test('Production policies invalidate only connections whose effective environment changes', async (t) => {
  const { owner, ok } = await setup(t)
  const base = { ...blankProfile('postgres'), host: 'db.invalid' }
  const dev = await ok(owner, 'save', { profile: { ...base, env: 'dev', name: 'Dev' } })
  const prod = await ok(owner, 'save', { profile: { ...base, env: 'prod', name: 'Prod' } })
  const before = await ok(owner, 'syncProfiles', { revision: '' })
  await ok(owner, 'teamPublish', { source: prod.id, audience: [], useLogin: false })
  const protectedList = await ok(owner, 'syncProfiles', { revision: before.revision })
  assert.equal(protectedList.profiles?.find((p) => p.id === dev.id)?.env, 'prod')
  assert.notEqual(before.versions?.[dev.id], protectedList.versions?.[dev.id])
  assert.equal(before.versions?.[prod.id], protectedList.versions?.[prod.id])
  const [shared] = (await ok(owner, 'teamOverview')).sources
  await ok(owner, 'teamRevoke', { id: shared.id, updated: shared.updated })
  const after = await ok(owner, 'syncProfiles', { revision: protectedList.revision })
  assert.equal(after.profiles?.find((p) => p.id === dev.id)?.env, 'dev')
  assert.notEqual(after.versions?.[dev.id], protectedList.versions?.[dev.id])
})
test('Production approval is target-bound, single-use, independently reviewed, and separate from private SQL history', async (t) => {
  const { owner, author, reviewer, reader, ok, raw } = await setup(t)
  const p = await ok(author, 'save', {
    profile: { ...blankProfile('sqlite'), file: 'production.db', env: 'prod' },
    create: true,
  })
  const id = p.id
  await ok(author, 'connect', { id })
  const payload = {
    id,
    sql: 'CREATE TABLE protected_table (id INTEGER)',
    approved: true,
    maxRows: 10,
    history: false,
    confirmedTarget: productionTarget(p),
  }
  const read = { ...payload, sql: 'WITH numbers AS (SELECT 73 AS n) SELECT n FROM numbers' }
  assert.equal((await ok(author, 'execute', read)).results[0].rows[0][0], 73)
  assert.equal((await ok(author, 'teamOverview')).approvals.length, 0)
  const change = {
    ...payload,
    sql: 'WITH numbers AS (SELECT 73 AS n) DELETE FROM protected_table WHERE id IN (SELECT n FROM numbers)',
  }
  assert.equal((await raw(author, 'execute', change)).code, 'FORBIDDEN')
  assert.equal((await raw(author, 'execute', payload)).code, 'FORBIDDEN')
  const args = { ...payload, requestReview: true }
  assert.equal((await raw(author, 'execute', args)).code, 'APPROVAL_PENDING')
  assert.equal((await raw(author, 'execute', args)).code, 'APPROVAL_PENDING')
  assert.equal((await ok(reader, 'teamOverview')).approvals.length, 0)
  const reviews = (await ok(reviewer, 'teamOverview')).approvals
  assert.equal(reviews.length, 1)
  assert.equal(reviews[0].sql, args.sql)
  assert.equal(
    (
      await ok(author, 'execute', {
        id,
        sql: "SELECT count(*) FROM sqlite_master WHERE name='protected_table'",
        maxRows: 1,
        history: false,
      })
    ).results[0].rows[0][0],
    0,
  )
  const review = { id: reviews[0].id, action: 'approve' as const, comment: 'reviewed' }
  assert.equal((await raw(author, 'teamReview', review)).code, 'FORBIDDEN')
  assert.equal((await raw(reader, 'teamReview', review)).code, 'FORBIDDEN')
  await ok(reviewer, 'teamReview', review)
  assert.equal((await raw(owner, 'teamReview', review)).ok, false)
  assert.equal((await raw(author, 'execute', { ...payload, sql: args.sql + ';' })).code, 'FORBIDDEN')
  const results = await Promise.all([raw(author, 'execute', payload), raw(author, 'execute', payload)])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal((await ok(author, 'teamOverview')).approvals[0].state, 'used')
  assert.equal((await raw(author, 'execute', payload)).code, 'FORBIDDEN')
  assert.equal(
    (
      await raw(author, 'beginImport', {
        id,
        table: 'protected_table',
        columns: ['id'],
        expected: 1,
        confirmedTarget: productionTarget(p, 'protected_table'),
      })
    ).code,
    'FORBIDDEN',
  )
  assert.equal(
    (await raw(author, 'execute', { ...args, sql: "ALTER USER demo PASSWORD 'sensitive-only'" })).code,
    'FORBIDDEN',
  )
  assert.equal((await ok(author, 'history')).length, 0)
  const entries = await ok(owner, 'teamAudit', { actor: 'author', search: 'CREATE' })
  assert.ok(entries.some((e) => e.status === 'ok' && e.action === 'execute' && e.fingerprint))
  assert.ok(entries.some((e) => e.status === 'blocked'))
  assert.ok(entries.some((e) => e.status === 'pending'))
  assert.doesNotMatch(JSON.stringify(await ok(owner, 'teamAudit', {})), /protected_table \(id|sensitive-only/)
})
