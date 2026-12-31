import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { request } from 'node:https'
import { execFileSync } from 'node:child_process'
import { setTimeout as pause } from 'node:timers/promises'

// An isolated project name, loopback port and named volume keep this smoke
// test independent of any locally configured compose project or workspace.
const project = 'dbsail-fixture-' + randomBytes(10).toString('hex')
const host = '127.0.0.1'
const probe = createServer()
await new Promise((resolve, reject) => {
  probe.once('error', reject)
  probe.listen(0, host, resolve)
})
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const origin = 'https://' + host + ':' + port
const env = {
  ...process.env,
  DBSAIL_ORIGIN: origin,
  DBSAIL_WEB_PORT: String(port),
  DBSAIL_ADMINS: 'admin',
  DBSAIL_ALLOWED_HOSTS: '',
  DBSAIL_PUBLIC_SHARES: '0',
}
const compose = (args, quiet = false) =>
  execFileSync('docker', ['compose', '-p', project, '-f', 'compose.yaml', ...args], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 600000,
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env,
  })?.trim()
const exec = (...args) => compose(['exec', '-T', 'dbsail', ...args], true)
let token, ca
async function run(method, payload) {
  const result = await new Promise((resolve, reject) => {
    // A container restart invalidates pooled TLS sockets.
    const r = request(
      {
        host,
        port,
        ca,
        agent: false,
        method: 'POST',
        path: '/api',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, Origin: origin },
        timeout: 20000,
      },
      (res) => {
        let text = ''
        res.on('data', (chunk) => {
          text += chunk.toString()
        })
        res.on('end', () => {
          try {
            resolve(JSON.parse(text))
          } catch {
            reject(Error('Bad response'))
          }
        })
      },
    )
    r.on('timeout', () => r.destroy())
    r.on('error', reject)
    r.end(JSON.stringify({ method, payload }))
  })
  assert.ok(result.ok, result.error)
  return result.data
}
try {
  compose(['config', '--quiet'])
  compose(['up', '--build', '-d', '--wait', '--wait-timeout', '90'])
  assert.equal(compose(['port', 'dbsail', '7443'], true), host + ':' + port)
  assert.equal(exec('id', '-un'), 'node')
  token = exec('node', 'start.mjs', 'key')
  assert.ok(token.length >= 32)
  ca = exec('cat', '/data/private/local.pem')
  const info = await run('init')
  assert.equal(info.membership.role, 'admin')
  const p = info.profiles[0]
  await run('connect', { id: p.id })
  const reply = await run('execute', { id: p.id, maxRows: 10, sql: 'select count(*) from orders' })
  assert.ok(reply.results[0].rows[0][0] > 0)
  const duck = await run('save', {
    profile: { ...p, id: '', file: 'test.duckdb', engine: 'duckdb', name: 'Docker DuckDB' },
    create: true,
  })
  await run('connect', { id: duck.id })
  const check = async () =>
    assert.equal(
      (await run('execute', { id: duck.id, maxRows: 10, sql: 'select 41+1' })).results[0].rows[0][0],
      42,
    )
  await check()
  compose(['restart', 'dbsail'])
  for (let i = 0; ; i++) {
    try {
      exec('node', 'start.mjs', 'health')
      break
    } catch (e) {
      if (i > 25) throw e
      await pause(480)
    }
  }
  assert.ok((await run('init')).profiles.some((p) => p.id === duck.id))
  await run('connect', { id: duck.id })
  await check()
  assert.ok(!compose(['logs'], true).includes(token))
  console.log(
    'PASS Docker Compose health, HTTPS, non-root user, bootstrap key, SQLite, DuckDB and restart persistence',
  )
} finally {
  compose(['down', '--volumes', '--rmi', 'local'])
}
