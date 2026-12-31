import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomBytes, X509Certificate } from 'node:crypto'
import { get } from 'node:https'

process.umask(0o077)
const env = process.env
const folder = '/data/private'
const users = folder + '/users.json'
const cert = folder + '/local.pem'
const key = folder + '/local.key'
const origin = env.DBSAIL_ORIGIN || 'https://127.0.0.1:7443'
const port = Number(env.DBSAIL_PORT || 7443)
const action = process.argv[2]
if (action === 'health') {
  const url = new URL(origin)
  const request = get(
    {
      host: '127.0.0.1',
      port,
      path: '/auth/options',
      servername: url.hostname === '127.0.0.1' ? '' : url.hostname,
      headers: { Host: url.host },
      ca: env.DBSAIL_CERT ? undefined : readFileSync(cert),
      timeout: 4000,
    },
    (res) => {
      res.resume()
      process.exitCode = res.statusCode === 200 ? 0 : 1
    },
  )
  request.on('timeout', () => request.destroy())
  request.on('error', () => {
    process.exitCode = 1
  })
} else if (action === 'key') {
  if (env.DBSAIL_USERS || env.DBSAIL_IDENTITY || !existsSync(users))
    throw Error('No generated account is configured.')
  // Only an explicit command from a container administrator can print the bootstrap key.
  console.log(JSON.parse(readFileSync(users, 'utf8')).admin)
} else if (action === 'fingerprint') {
  console.log(new X509Certificate(readFileSync(env.DBSAIL_CERT || cert)).fingerprint256)
} else {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (!env.DBSAIL_USERS && !env.DBSAIL_IDENTITY) {
    if (!existsSync(users)) {
      writeFileSync(users, JSON.stringify({ admin: randomBytes(32).toString('base64url') }), {
        flag: 'wx',
        mode: 0o600,
      })
    }
    env.DBSAIL_USERS = users
    env.DBSAIL_ADMINS ||= 'admin'
  }
  if (!!env.DBSAIL_CERT !== !!env.DBSAIL_KEY) throw Error('Provide both DBSAIL_CERT and DBSAIL_KEY.')
  if (!env.DBSAIL_CERT) {
    if (!['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
      throw Error('Supply a trusted TLS key and certificate for an external origin.')
    if (!existsSync(key) && !existsSync(cert)) {
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-days',
          '365',
          '-subj',
          '/CN=localhost',
          '-addext',
          'subjectAltName=IP:127.0.0.1,DNS:localhost',
          '-keyout',
          key + '.new',
          '-out',
          cert + '.new',
        ],
        { stdio: 'ignore' },
      )
      renameSync(key + '.new', key)
      renameSync(cert + '.new', cert)
    }
    env.DBSAIL_CERT = cert
    env.DBSAIL_KEY = key
  }
  env.DBSAIL_ORIGIN = origin
  await import('./web.cjs')
}
