// Disposable HTTPS, LDAPS and OIDC endpoints. No external identity provider
// or OS certificate store changes are needed for this integration test.
import assert from 'node:assert/strict'
import { randomBytes, createHash, generateKeyPairSync, sign } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServer as https } from 'node:https'
import { createServer as tls } from 'node:tls'
import { createServer } from 'node:net'
import { BerReader, BerWriter } from 'ldapts'
import { chromium, expect } from '@playwright/test'
import { fixture, logout, stopChild } from './lifecycle.mjs'

const out = resolve('work', 'e2e-identity')
const { path: root, dispose } = fixture(out, 'test-')
const file = (name) => join(root, name)
const random = () => randomBytes(32).toString('base64url')
const clientSecret = random(),
  password = random(),
  dn = 'uid=fixture,ou=users,dc=example,dc=test'
const host = '127.0.0.1'
const gitSsl = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
const openssl = process.env.DBSAIL_OPENSSL || (existsSync(gitSsl) ? gitSsl : 'openssl')
const servers = []
async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, resolve)
  })
  servers.push(server)
  return server.address().port
}
let browser, proc, issuer, origin
let subject = 'employee-id',
  bindings = 0,
  grants = 0
const errorMessages = []
const client = 'dbsail-test'
const codes = new Map()
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'local', use: 'sig', alg: 'RS256' }
const encode = (x) => Buffer.from(JSON.stringify(x)).toString('base64url')
function jwt(nonce) {
  const now = Math.floor(Date.now() / 1000)
  const data =
    encode({ alg: 'RS256', kid: 'local', typ: 'JWT' }) +
    '.' +
    encode({ iss: issuer, aud: client, sub: subject, iat: now, exp: now + 300, nonce })
  return data + '.' + sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')
}
async function provider(req, res) {
  const url = new URL(req.url, issuer)
  const json = (value) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(value))
  }
  if (url.pathname === '/.well-known/openid-configuration')
    return json({
      issuer,
      authorization_endpoint: issuer + '/login',
      token_endpoint: issuer + '/token',
      jwks_uri: issuer + '/keys',
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'],
    })
  if (url.pathname === '/keys') return json({ keys: [jwk] })
  if (url.pathname === '/login') {
    const p = url.searchParams
    assert.equal(p.get('client_id'), client)
    assert.equal(p.get('code_challenge_method'), 'S256')
    assert.equal(p.get('redirect_uri'), origin + '/auth/callback')
    assert.ok(p.get('nonce') && p.get('state'))
    const code = random()
    codes.set(code, p)
    const landing = new URL(p.get('redirect_uri'))
    landing.searchParams.set('code', code)
    landing.searchParams.set('state', p.get('state'))
    res.writeHead(303, { Location: landing.href })
    return res.end()
  }
  if (url.pathname === '/token') {
    const body = []
    for await (const chunk of req) body.push(chunk)
    const p = new URLSearchParams(Buffer.concat(body).toString())
    const prior = codes.get(p.get('code'))
    assert.ok(prior)
    codes.delete(p.get('code'))
    const basic = req.headers.authorization ?? ''
    assert.ok(
      basic.startsWith('Basic ') &&
        decodeURIComponent(Buffer.from(basic.slice(6), 'base64').toString()) === client + ':' + clientSecret,
    )
    assert.ok(
      createHash('sha256').update(p.get('code_verifier')).digest('base64url') === prior.get('code_challenge'),
    )
    grants++
    return json({
      token_type: 'Bearer',
      expires_in: 300,
      access_token: random(),
      id_token: jwt(prior.get('nonce')),
    })
  }
  res.writeHead(404)
  res.end()
}
function directory(socket) {
  socket.on('error', () => {})
  socket.on('data', (data) => {
    try {
      const r = new BerReader(data)
      r.readSequence()
      const messageId = r.readInt()
      if (r.peek() !== 0x60) {
        socket.end()
        return
      }
      r.readSequence(0x60)
      assert.equal(r.readInt(), 3)
      const user = r.readString(),
        pwd = r.readString(0x80)
      bindings++
      const w = new BerWriter()
      w.startSequence()
      w.writeInt(messageId)
      w.startSequence(0x61)
      w.writeEnumeration(user === dn && pwd === password ? 0 : 49)
      w.writeString('')
      w.writeString('')
      w.endSequence()
      w.endSequence()
      socket.write(w.buffer)
    } catch (e) {
      errorMessages.push(e.message)
      socket.destroy()
    }
  })
}
try {
  execFileSync(
    openssl,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      file('key.pem'),
      '-out',
      file('cert.pem'),
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1,DNS:localhost',
    ],
    { windowsHide: true, stdio: 'pipe' },
  )
  const keys = { cert: readFileSync(file('cert.pem')), key: readFileSync(file('key.pem')) }
  const portProbe = createServer()
  const port = await listen(portProbe)
  servers.pop()
  await new Promise((resolve) => portProbe.close(resolve))
  origin = 'https://' + host + ':' + port
  issuer =
    'https://' +
    host +
    ':' +
    (await listen(
      https(
        keys,
        (req, res) =>
          void provider(req, res).catch((e) => {
            errorMessages.push(e.message)
            res.writeHead(500)
            res.end()
          }),
      ),
    ))
  const ldap = await listen(tls(keys, directory))
  writeFileSync(file('secret.txt'), clientSecret, { mode: 0o600 })
  writeFileSync(
    file('identity.json'),
    JSON.stringify({
      oidc: { issuer, clientId: client, secretFile: 'secret.txt', subjects: { 'employee-id': 'enterprise' } },
      ldap: { url: 'ldaps://localhost:' + ldap, caFile: 'cert.pem', accounts: { directory: dn } },
    }),
  )
  const env = {
    ...process.env,
    NODE_EXTRA_CA_CERTS: file('cert.pem'),
    DBSAIL_HOME: file('home'),
    DBSAIL_ORIGIN: origin,
    DBSAIL_HOST: host,
    DBSAIL_PORT: String(port),
    DBSAIL_CERT: file('cert.pem'),
    DBSAIL_KEY: file('key.pem'),
    DBSAIL_USERS: '',
    DBSAIL_IDENTITY: file('identity.json'),
    DBSAIL_ADMINS: 'enterprise',
    DBSAIL_ALLOWED_HOSTS: '',
  }
  proc = spawn(process.execPath, [process.env.DBSAIL_WEB_ENTRY || 'dist/web.cjs'], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const output = []
  proc.stderr.on('data', (data) => output.push(String(data)))
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Identity server timeout')), 12000)
    proc.stdout.on('data', (data) => {
      if (String(data).includes(origin)) {
        clearTimeout(timer)
        resolve()
      }
    })
    proc.on('exit', () => {
      clearTimeout(timer)
      reject(Error('Identity server exited. ' + output.join('').slice(-600)))
    })
  })
  browser = await chromium.launch({ channel: process.env.DBSAIL_CHROME || 'chrome', headless: true })
  const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1120, height: 730 } })
  page.on('pageerror', (e) => errorMessages.push(e.message))
  page.setDefaultTimeout(8500)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(origin)
  await button('LDAP').click()
  await page.screenshot({ path: join(out, 'login.png') })
  await page.getByPlaceholder('企业账号').fill('directory')
  await page.getByPlaceholder('目录密码').fill(password)
  await button('进入工作区').click()
  await expect(page.locator('.web-badge')).toContainText('directory', { timeout: 10000 })
  assert.equal(bindings, 1)
  const auth = await page.evaluate(() => sessionStorage.getItem('dbsail.access'))
  await expect(page.locator('.grid-row').first()).toBeVisible()
  await logout(page)
  const stale = await page.request.post(origin + '/api', {
    headers: { Authorization: 'Bearer ' + auth },
    data: { method: 'init' },
  })
  assert.equal(stale.status(), 401)
  await button('企业单点登录').click()
  await expect(page.locator('.web-badge')).toContainText('enterprise', { timeout: 10000 })
  assert.equal(new URL(page.url()).search, '')
  const next = await page.evaluate(() => sessionStorage.getItem('dbsail.access'))
  const link = await page.request.post(origin + '/api', {
    headers: { Authorization: 'Bearer ' + next },
    data: {
      method: 'shareReport',
      payload: {
        minutes: 10,
        membersOnly: true,
        data: {
          title: 'SSO report',
          note: '',
          fields: ['v'],
          rows: [[4]],
          label: 0,
          metric: 0,
          chart: 'table',
          more: false,
        },
      },
    },
  })
  const snapshot = (await link.json()).data.token
  await expect(page.locator('.grid-row').first()).toBeVisible()
  await logout(page)
  await page.goto(origin + '/?view=1#share=' + snapshot)
  await button('企业单点登录').click()
  await expect(page.locator('.shared-page')).toContainText('SSO report', { timeout: 10000 })
  await expect(page.locator('.rail')).toHaveCount(0)
  subject = 'unassigned'
  await page.goto(origin + '/?fresh=1')
  await expect(page.locator('.web-badge')).toContainText('enterprise')
  await expect(page.locator('.grid-row').first()).toBeVisible()
  await logout(page)
  await button('企业单点登录').click()
  await expect(page.locator('.gate')).toContainText('企业登录未完成')
  assert.equal(grants, 3)
  assert.deepEqual(errorMessages, [])
  assert.ok(!output.join('').includes(password) && !output.join('').includes(clientSecret))
  console.log(
    'PASS isolated LDAPS bind, enterprise logout, OIDC with PKCE and signed ID tokens, read-only handoff and unassigned account rejection',
  )
} finally {
  if (errorMessages.length) console.error(errorMessages)
  await browser?.close()
  await stopChild(proc)
  for (const server of servers) {
    server.close()
    server.closeAllConnections?.()
  }
  await dispose()
}
