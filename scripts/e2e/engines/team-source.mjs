import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { startWeb } from '../../../src/server/web/http.ts'
import { spawnNode } from '../../../src/server/bridge.ts'
import { productionTarget } from '../../../src/shared/connections/production.ts'
import { targetId, resolveTarget } from '../../../src/shared/connections/connectionScope.ts'

// This receives only the disposable PostgreSQL fixture. No local profile,
// user database password or persistent workspace is needed.
export async function verifyTeamSource(root, { profile, password }) {
  const keys = Object.fromEntries(
    ['owner', 'analyst', 'reader', 'reviewer'].map((u) => [u, randomBytes(32).toString('base64url')]),
  )
  const server = await startWeb({
    root,
    users: keys,
    admins: ['owner'],
    hosts: [profile.host + ':' + profile.port],
    spawn: spawnNode,
  })
  async function request(actor, method, payload, versions) {
    const response = await fetch(server.origin + '/api', {
      method: 'POST',
      headers: {
        origin: server.origin,
        'content-type': 'application/json',
        authorization: 'Bearer ' + keys[actor],
      },
      body: JSON.stringify({ method, payload, versions, transactions: {} }),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  async function call(actor, method, payload) {
    const result = await request(actor, method, payload)
    assert.ok(result.ok, method + ' ' + result.error)
    for (const item of result.data?.results ?? []) assert.ifError(item.error)
    return result.data
  }
  try {
    await call('owner', 'teamAccount', { action: 'role', name: 'reviewer', role: 'reviewer' })
    await call('owner', 'teamAccount', { action: 'role', name: 'reader', role: 'viewer' })
    const personal = await call('owner', 'save', {
      profile: { ...profile, env: 'prod', schema: 'public' },
      password,
    })
    const first = await call('analyst', 'init')
    const publish = { source: personal.id, useLogin: false, audience: ['analyst', 'reader'] }
    await call('owner', 'teamPublish', publish)
    const shared = await call('analyst', 'syncProfiles', { revision: first.revision })
    const source = shared.profiles.find((p) => p.managed === 'team')
    assert.ok(source)
    assert.ok(!JSON.stringify(shared).includes(password))
    assert.equal(source.hasPassword, false)
    assert.equal((await call('reviewer', 'init')).profiles.length, 1)
    await call('analyst', 'connect', { id: source.id, password })
    await call('analyst', 'pgBrowse', { id: source.id, database: 'warehouse', schema: 'reports' })
    const id = targetId(source, 'warehouse', 'reports')
    await call('analyst', 'connect', { id })
    const query = { id, sql: 'SELECT current_database(),current_schema(),id FROM customers', maxRows: 5 }
    const rows = await call('analyst', 'execute', query)
    assert.deepEqual(rows.results[0].rows, [['warehouse', 'reports', 73]])
    const args = {
      id,
      maxRows: 5,
      sql: 'CREATE TEMP TABLE approval_fixture AS SELECT id FROM customers',
      approved: true,
      confirmedTarget: productionTarget(resolveTarget(source, id)),
      requestReview: true,
    }
    await call('reader', 'connect', { id, password })
    assert.equal((await request('reader', 'execute', args)).code, 'FORBIDDEN')
    assert.equal((await request('analyst', 'execute', args)).code, 'APPROVAL_PENDING')
    const [review] = (await call('reviewer', 'teamOverview')).approvals
    assert.match(review.target, /warehouse.*reports/)
    await call('reviewer', 'teamReview', { id: review.id, action: 'approve', comment: 'Temporary fixture' })
    await call('analyst', 'execute', args)
    assert.deepEqual(
      (await call('analyst', 'execute', { ...query, sql: 'SELECT id FROM approval_fixture' })).results[0]
        .rows,
      [[73]],
    )
    assert.equal((await request('analyst', 'execute', { ...args, requestReview: false })).code, 'FORBIDDEN')
    const [published] = (await call('owner', 'teamOverview')).sources
    await call('owner', 'teamPublish', { ...publish, updated: published.updated, audience: ['reader'] })
    assert.equal((await call('analyst', 'syncProfiles', { revision: shared.revision })).profiles.length, 1)
    assert.equal((await request('analyst', 'execute', query, shared.versions)).ok, false)
    const audit = await call('owner', 'teamAudit', { actor: 'analyst', search: 'CREATE' })
    assert.ok(audit.some((row) => row.status === 'ok') && audit.some((row) => row.status === 'pending'))
    assert.ok(!JSON.stringify(audit).includes(password))
    console.log(
      'PASS PostgreSQL published source, cross-database target, viewer, independent approval, single execution, audit and revocation',
    )
  } finally {
    await server.close()
  }
}
