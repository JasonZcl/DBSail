// Exercise the drivers in throwaway databases. Do not use configured or
// installed instances, data directories, backup tools or saved credentials.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { blankProfile } from '../../../src/shared/model.ts'
import { docker, testInstances, checkImages } from '../containers.mjs'
import { fixture } from '../lifecycle.mjs'
import { verifyMySQL } from './mysql-service.mjs'
import { cluster } from './postgres.mjs'
import { verifyTeamSource } from './team-source.mjs'

const database = 'sail_lab'
const user = 'analyst'
const secret = () => randomBytes(22).toString('hex')
const credentials = (engine, port, password) => ({
  profile: { ...blankProfile(engine), name: engine, host: '127.0.0.1', port: Number(port), user, database },
  password,
})
async function withServer(image, run) {
  const engine = image.split(':')[0]
  const prefix = engine.toUpperCase()
  const password = secret()
  const environment = {
    [prefix + '_ROOT_PASSWORD']: secret(),
    [prefix + '_USER']: user,
    [prefix + '_DATABASE']: database,
    [prefix + '_PASSWORD']: password,
  }
  const id = docker(
    [
      'run',
      '--pull=never',
      '--rm',
      '-d',
      '--tmpfs',
      '/var/lib/mysql',
      '-p',
      '127.0.0.1::3306',
      ...Object.keys(environment).flatMap((key) => ['-e', key]),
      image,
    ],
    environment,
  )
  assert.match(id, /^[0-9a-f]{64}$/)
  try {
    const target = docker(['port', id, '3306/tcp']).match(/^127\.0\.0\.1:(\d+)$/)
    assert.ok(target)
    for (let i = 0; ; i++) {
      try {
        const version = docker(
          [
            'exec',
            '-e',
            'MYSQL_PWD',
            id,
            engine,
            '--protocol=tcp',
            '--host=127.0.0.1',
            '-u',
            user,
            '-N',
            '-B',
            database,
            '-e',
            'SELECT VERSION()',
          ],
          { MYSQL_PWD: password },
        )
        console.log('Ready', engine, version)
        break
      } catch (error) {
        if (i >= 90) throw error
        await pause(550)
      }
    }
    const config = credentials(engine, target[1], password)
    const admin = (sql) =>
      docker(['exec', '-e', 'MYSQL_PWD', id, engine, '-uroot', '-N', '-B', '-e', sql], {
        MYSQL_PWD: environment[prefix + '_ROOT_PASSWORD'],
      })
    await verifyMySQL(config, admin)
    await run(config)
  } finally {
    docker(['stop', '--time', '6', id])
  }
}

async function verify(entries) {
  const { path, dispose } = fixture('work', 'e2e-relational-')
  try {
    await verifyTeamSource(path, entries[0])
    testInstances(path, entries, ['db', 'sessions', 'ssh', 'exchange', 'bulk', 'streamFile'], {
      DBSAIL_GRID_FIXTURES: '1',
      DBSAIL_SCOPE_TEST: '1',
      DBSAIL_DIRECTORY_FIXTURES: '1',
    })
  } finally {
    await dispose()
  }
}

checkImages(['mysql:8.4', 'mariadb:11.4', 'postgres:17.12-alpine'])
await withServer('mysql:8.4', (mysql) =>
  withServer('mariadb:11.4', (maria) =>
    cluster(async ({ port, password, sql }) => {
      sql('CREATE DATABASE sail_lab OWNER analyst;')
      await verify([credentials('postgres', port, password), mysql, maria])
    }),
  ),
)
