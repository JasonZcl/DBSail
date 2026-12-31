import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { ReportData } from '../../src/shared/workspace'
import { suggestedColumns, selectData, chartValues } from '../../src/shared/reports'
import { spawnNode } from '../../src/server/bridge'
import { startWeb } from '../../src/server/web/http'
import { ReportBook } from '../../src/server/web/reports'
import { validate } from '../../src/server/validation'

const temp = () => mkdtempSync(join(tmpdir(), 'dbsail-reports-'))
const clean = (root: string) =>
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
const data: ReportData = {
  title: 'Q1',
  note: '',
  label: 0,
  metric: 1,
  fields: ['company', 'amount'],
  rows: [
    ['A', 14],
    ['B', -3],
  ],
  more: false,
  chart: 'bar',
}
test('Reports copy allowlisted cells only and identify partial results, not SQL or credentials', () => {
  const original = {
    sql: 'SELECT * FROM secret',
    fields: ['company', 'total', 'EMAIL', 'access_token', '密码', 'api-key', '头像'].map((name, i) => ({
      name,
      type: i === 6 ? 'blob' : 'text',
    })),
    rows: [
      ['North', 6, 'x', 'y', 'p', 's', 'z'],
      ['East', 2, 'e', 't', 'p', 'k', 'a'],
    ],
    more: false,
    affected: 0,
  }
  const columns = suggestedColumns(original)
  assert.deepEqual(columns, [0, 1])
  const filtered = selectData(original, columns, 1)
  assert.deepEqual(filtered, { fields: ['company', 'total'], rows: [['North', 6]], more: true })
  assert.deepEqual(
    chartValues({
      ...data,
      rows: [
        ['A', null],
        ['B', '-3'],
        ['C', '12dog'],
        ['D', 0],
      ],
    }).map((p) => p.value),
    [-3, 0],
  )
  assert.throws(() =>
    validate('shareReport', { minutes: 10, membersOnly: true, data: { ...data, sql: 'hidden' } }),
  )
  assert.throws(() => validate('saveReport', { data: { ...data, rows: [[1]] } }))
  assert.throws(() => validate('shareReport', { minutes: 525600, membersOnly: false, data }))
  assert.throws(() =>
    validate('shareReport', {
      minutes: 60,
      membersOnly: false,
      data: { ...data, rows: Array(501).fill([1, 2]) },
    }),
  )
})
test('A saved report is private and versioned, shares expire and are separate immutable copies', (t) => {
  const root = temp()
  let db = new ReportBook(root, true)
  t.after(() => {
    db.close()
    clean(root)
  })
  const r = db.save('alice', { data })
  const link = db.share('alice', { data, minutes: 10, membersOnly: false })
  assert.equal(db.list('bob').reports.length, 0)
  assert.equal(db.list('bob').shares.length, 0)
  assert.throws(() => db.save('bob', { id: r.id, updated: r.updated, data }))
  const next = db.save('alice', { id: r.id, updated: r.updated, data: { ...data, title: 'Q2' } })
  assert.throws(() => db.remove('alice', r))
  assert.throws(() => db.save('alice', { data: { ...data, rows: [['A', 'x'.repeat(1024 * 1024)]] } }))
  const id = db.list('alice').shares[0].id
  assert.throws(() => db.revoke('bob', id))
  db.close()
  db = new ReportBook(root, true)
  assert.equal(db.list('alice').reports[0].title, 'Q2')
  db.remove('alice', next)
  assert.deepEqual(db.open(link.token, false)?.data, data)
  assert.equal(db.open(id, true), undefined)
  t.mock.method(Date, 'now', () => link.expires)
  assert.equal(db.open(link.token, true), undefined)
  assert.equal(db.list('alice').shares.length, 0)
})
test('Public links cannot call the workspace API, and team links require sign-in and support revocation', async (t) => {
  const root = temp()
  const credential = () => randomBytes(32).toString('base64url')
  const users = { alice: credential(), bob: credential() }
  const server = await startWeb({ root, users, admins: ['alice'], spawn: spawnNode })
  const local = await startWeb({ root: join(root, 'personal'), spawn: spawnNode })
  t.after(async () => {
    await Promise.all([server.close(), local.close()])
    clean(root)
  })
  const post = async (url: string, body: unknown, token?: string) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body),
    })
    return { status: response.status, ...((await response.json()) as any) }
  }
  const share = (origin: string, key: string, membersOnly: boolean) =>
    post(origin + '/api', { method: 'shareReport', payload: { data, minutes: 10, membersOnly } }, key)
  const shared = server.origin + '/shared'
  const token = (await share(server.origin, users.alice, true)).data.token
  assert.equal((await share(server.origin, users.alice, false)).ok, false)
  assert.equal((await post(shared, { token })).status, 401)
  const seen = await post(shared, { token }, users.bob)
  assert.deepEqual(seen.data.data, data)
  assert.equal(seen.data.owner, undefined)
  const owner = await post(server.origin + '/api', { method: 'reports' }, users.alice)
  assert.ok(!JSON.stringify(owner).includes(token))
  const revoke = { method: 'revokeShare', payload: { id: owner.data.shares[0].id } }
  assert.equal((await post(server.origin + '/api', revoke, users.bob)).ok, false)
  assert.equal((await post(server.origin + '/api', revoke, users.alice)).ok, true)
  assert.equal((await post(shared, { token }, users.bob)).status, 404)
  const anon = (await share(local.origin, new URL(local.url).hash.slice(1), false)).data.token
  assert.equal((await post(local.origin + '/api', { method: 'init' }, anon)).status, 401)
  assert.deepEqual((await post(local.origin + '/shared', { token: anon })).data.data, data)
  assert.equal((await post(local.origin + '/shared', { token })).status, 404)
})
