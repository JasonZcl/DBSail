// All writes and test accounts are local to these temporary containers.
// No application connection or external database config is accepted.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { MongoClient } from 'mongodb'
import { createClient } from '@redis/client'
import { blankProfile } from '../../../src/shared/model.ts'
import { docker, testInstances, chooseEngines, closeInstances } from '../containers.mjs'
import { fixture } from '../lifecycle.mjs'

const host = '127.0.0.1'
const user = 'sail_reader'
const secret = () => randomBytes(24).toString('hex')
const plans = {
  redis: { image: 'redis:alpine', port: 6379, data: '/data', database: '0' },
  mongodb: { image: 'mongo:7.0', port: 27017, data: '/data/db', database: 'sailtest' },
  clickhouse: {
    image: 'clickhouse/clickhouse-server:25.8-alpine',
    port: 8123,
    data: '/var/lib/clickhouse',
    database: 'default',
  },
}
const targets = chooseEngines(plans)
const { path, dispose } = fixture('work', 'dbsail-readers-')
const ids = []
function temporary(name, config) {
  const file = join(path, name + '.json')
  writeFileSync(file, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
  return file
}
function seed(engine, port, password, username) {
  const file = temporary(engine, { engine, port, password, user: username })
  execFileSync(process.execPath, ['scripts/e2e/fixtures/seed-inspectors.mjs', '--empty-local', file], {
    stdio: 'inherit',
    windowsHide: true,
  })
}
async function provision(engine) {
  const { image, port: internal, data, database } = plans[engine]
  const admin = secret(),
    password = secret()
  const env =
    engine === 'redis'
      ? { SAIL_SECRET: admin }
      : engine === 'mongodb'
        ? { MONGO_INITDB_ROOT_USERNAME: 'writer', MONGO_INITDB_ROOT_PASSWORD: admin }
        : { CLICKHOUSE_USER: user, CLICKHOUSE_PASSWORD: password }
  const entry =
    engine === 'redis'
      ? ['sh', '-c', 'exec redis-server --save "" --appendonly no --requirepass "$SAIL_SECRET"']
      : []
  const id = docker(
    [
      'run',
      '--pull=never',
      '-d',
      '--tmpfs',
      data,
      '-p',
      host + '::' + internal,
      ...Object.keys(env).flatMap((k) => ['-e', k]),
      image,
      ...entry,
    ],
    env,
  )
  assert.match(id, /^[a-f0-9]{64}$/)
  ids.push(id)
  const binding = docker(['port', id, internal + '/tcp']).match(/^127\.0\.0\.1:(\d+)$/)
  assert.ok(binding)
  const port = Number(binding[1])
  for (let i = 0; ; i++) {
    try {
      if (engine === 'redis')
        assert.equal(
          docker(['exec', '-e', 'REDISCLI_AUTH', id, 'redis-cli', 'PING'], { REDISCLI_AUTH: admin }),
          'PONG',
        )
      else if (engine === 'mongodb') {
        const client = new MongoClient('mongodb://' + host + ':' + port, {
          auth: { username: 'writer', password: admin },
          authSource: 'admin',
          directConnection: true,
          serverSelectionTimeoutMS: 1200,
        })
        try {
          await client.connect()
          await client.db('admin').command({ ping: 1 })
        } finally {
          await client.close()
        }
      } else {
        const response = await fetch('http://' + host + ':' + port + '/', {
          method: 'POST',
          headers: { 'X-ClickHouse-User': user, 'X-ClickHouse-Key': password },
          body: 'SELECT 1',
          signal: AbortSignal.timeout(1500),
        })
        assert.ok(response.ok && (await response.text()).trim() === '1')
      }
      break
    } catch (e) {
      if (i > 50) throw e
      await pause(400)
    }
  }
  if (engine === 'redis') {
    seed(engine, port, admin, 'default')
    const db = createClient({ socket: { host, port, reconnectStrategy: false }, password: admin })
    db.on('error', () => {})
    await db.connect()
    try {
      await db.sendCommand([
        'ACL',
        'SETUSER',
        user,
        'on',
        '>' + password,
        '~*',
        '+@read',
        '+info',
        '+ping',
        '+select',
        '+hello',
      ])
    } finally {
      db.destroy()
    }
  } else if (engine === 'mongodb') {
    seed(engine, port, admin, 'writer')
    const client = new MongoClient('mongodb://' + host + ':' + port, {
      auth: { username: 'writer', password: admin },
      authSource: 'admin',
      directConnection: true,
    })
    try {
      await client.connect()
      await client.db('admin').command({
        createUser: user,
        pwd: password,
        roles: [
          { role: 'read', db: 'sailtest' },
          { role: 'read', db: 'sailother' },
        ],
      })
    } finally {
      await client.close()
    }
  }
  console.log('Ready', image)
  return { profile: { ...blankProfile(engine), host, port, user, database, name: engine }, password }
}
try {
  const credentials = []
  for (const engine of targets) credentials.push(await provision(engine))
  testInstances(
    path,
    credentials,
    targets.map((e) => (e === 'mongodb' ? 'mongo' : e)),
    { DBSAIL_REDIS_FIXTURES: '1', DBSAIL_MONGO_FIXTURES: '1', DBSAIL_SCOPE_TEST: '1' },
  )
} finally {
  await closeInstances(ids, dispose)
}
