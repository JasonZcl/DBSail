// Exercise the extended SQL dialects against short-lived local nodes.
// Nodes use fresh storage and bind to ephemeral loopback ports. OceanBase CE
// uses a separate opt-in run so it does not compete for memory with the others.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import mysql from 'mysql2/promise'
import { blankProfile } from '../../../src/shared/model.ts'
import { targetId } from '../../../src/shared/connections/connectionScope.ts'
import { workspace } from '../../../tests/fixtures/liveWorkspace.ts'
import { docker, testInstances, chooseEngines, closeInstances } from '../containers.mjs'
import { fixture } from '../lifecycle.mjs'

const host = '127.0.0.1'
const plans = {
  oceanbase: {
    image: 'oceanbase/oceanbase-ce:latest',
    port: 2881,
    options: [
      '--memory=4850m',
      '--cpus=4',
      '-e',
      'MODE=SLIM',
      '-e',
      'OB_TENANT_PASSWORD',
      '-e',
      'OB_SYS_PASSWORD',
    ],
    args: [],
  },
  seekdb: { image: 'oceanbase/seekdb:latest', port: 2881, options: ['-e', 'ROOT_PASSWORD'], args: [] },
  cockroachdb: {
    image: 'cockroachdb/cockroach:v23.1.30',
    port: 26257,
    options: [
      '--entrypoint',
      '/cockroach/cockroach',
      '-e',
      'COCKROACH_SKIP_ENABLING_DIAGNOSTIC_REPORTING=true',
    ],
    args: [
      'start-single-node',
      '--insecure',
      '--store=type=mem,size=1GiB',
      '--cache=128MiB',
      '--max-sql-memory=256MiB',
      '--advertise-addr=127.0.0.1',
      '--listen-addr=0.0.0.0:26257',
      '--http-addr=127.0.0.1:8080',
    ],
  },
  tidb: {
    image: 'pingcap/tidb:v8.5.3',
    port: 4000,
    options: ['--tmpfs', '/tmp'],
    args: ['--store=unistore', '--path=/tmp/sail', '--host=0.0.0.0', '--advertise-address=127.0.0.1'],
  },
}
const targets = chooseEngines(plans, ['cockroachdb', 'tidb', 'seekdb'])
const ids = []
async function provision(engine) {
  const plan = plans[engine]
  const cr = engine === 'cockroachdb'
  const ob = engine === 'oceanbase'
  const secret = engine === 'seekdb' || ob ? 'A3d' + randomBytes(16).toString('hex') : ''
  const env = ob
    ? { OB_TENANT_PASSWORD: secret, OB_SYS_PASSWORD: 'B4e' + randomBytes(16).toString('hex') }
    : secret
      ? { ROOT_PASSWORD: secret }
      : {}
  const id = docker(
    ['run', '-d', '--pull=never', '-p', host + '::' + plan.port, ...plan.options, plan.image, ...plan.args],
    env,
  )
  assert.match(id, /^[a-f0-9]{64}$/)
  ids.push(id)
  if (docker(['inspect', '--format', '{{.State.Running}}', id]) !== 'true') {
    if (!secret) execFileSync('docker', ['logs', '--tail', '25', id], { stdio: 'inherit', windowsHide: true })
    throw Error('Failed to start ' + engine)
  }
  const address = docker(['port', id, plan.port + '/tcp']).match(/^127\.0\.0\.1:(\d+)$/)
  assert.ok(address)
  const port = Number(address[1])
  const cmd = (text) =>
    docker(['exec', id, '/cockroach/cockroach', 'sql', '--insecure', '--host=127.0.0.1', '-e', text])
  const statements = [
    'CREATE DATABASE sail_lab',
    'CREATE DATABASE sail_other',
    'CREATE TABLE sail_lab.scope_customers(id INT PRIMARY KEY, local_name VARCHAR(64))',
    "INSERT INTO sail_lab.scope_customers VALUES(71,'local')",
    'CREATE TABLE sail_other.scope_customers(id INT PRIMARY KEY, remote_name VARCHAR(64))',
    "INSERT INTO sail_other.scope_customers VALUES(72,'remote')",
  ]
  const password = cr ? '' : randomBytes(20).toString('hex')
  let admin
  for (let i = 0; ; i++) {
    try {
      if (cr) cmd('SELECT 1')
      else
        admin = await mysql.createConnection({
          host,
          port,
          user: ob ? 'root@test' : 'root',
          password: secret,
          connectTimeout: 2000,
        })
      break
    } catch (e) {
      if (i >= (ob ? 195 : 110) || docker(['inspect', '--format', '{{.State.Running}}', id]) !== 'true') {
        if (!secret)
          execFileSync('docker', ['logs', '--tail', '25', id], { stdio: 'inherit', windowsHide: true })
        throw e
      }
      await pause(550)
    }
  }
  if (cr)
    cmd(
      [
        ...statements,
        'CREATE SCHEMA sail_other.reports',
        'CREATE VIEW sail_other.reports.latest AS SELECT id FROM sail_other.public.scope_customers',
      ].join(';'),
    )
  else
    try {
      for (const text of [
        ...statements,
        'CREATE VIEW sail_other.latest AS SELECT id FROM sail_other.scope_customers',
        "CREATE USER 'analyst'@'%' IDENTIFIED BY '" + password + "'",
        "GRANT ALL ON sail_lab.* TO 'analyst'@'%'",
        "GRANT ALL ON sail_other.* TO 'analyst'@'%'",
      ])
        await admin.query(text)
    } finally {
      await admin.end()
    }
  console.log('Ready', plan.image)
  return {
    profile: {
      ...blankProfile(engine),
      name: engine,
      host,
      port,
      user: cr ? 'root' : ob ? 'analyst@test' : 'analyst',
      database: 'sail_lab',
    },
    password,
  }
}
async function check(input) {
  const { run, close } = workspace()
  try {
    const p = await run('save', input)
    const cr = p.engine === 'cockroachdb'
    const home = await run('connect', { id: p.id })
    console.log('Connected', p.engine, home.version)
    const database = 'sail_other',
      schema = cr ? 'public' : ''
    const child = targetId(p, database, schema)
    const read = async (id) =>
      (
        await run('browse', { id, table: 'scope_customers', filters: [], search: '', size: 50, offset: 0 })
      ).rows[0].map(String)
    assert.deepEqual(await read(p.id), ['71', 'local'])
    const search = async (term) =>
      (await run('pgBrowse', { id: p.id, database, search: { term, kind: 'all', exact: true, limit: 30 } }))
        .matches.items
    const remote = await search('REMOTE_NAME')
    assert.deepEqual(remote, [{ schema, kind: 'column', name: 'remote_name', table: 'scope_customers' }])
    assert.deepEqual(await search('latest'), [
      { schema: cr ? 'reports' : '', kind: 'view', name: 'latest', table: 'latest' },
    ])
    const meta = await run('pgBrowse', { id: p.id, database, schema: schema || undefined })
    assert.ok(meta.catalog.tables.some((t) => t.name === 'scope_customers'))
    assert.equal(home.database, p.database)
    await run('transaction', { id: p.id, action: 'begin' })
    await run('connect', { id: child })
    assert.deepEqual(await read(child), ['72', 'remote'])
    assert.deepEqual(await read(p.id), ['71', 'local'])
    assert.equal(await run('transaction', { id: p.id, action: 'rollback' }), false)
    assert.equal((await run('init')).profiles.filter((t) => t.engine === p.engine).length, 1)
    if (cr) {
      await assert.rejects(
        run('import', {
          id: p.id,
          table: 'rollback_probe',
          columns: ['id'],
          rows: [[1], [1]],
          create: [{ name: 'id', type: 'INTEGER', primary: true, required: true }],
        }),
        /duplicate|unique|重复|唯一/i,
      )
      assert.ok(!(await run('catalog', { id: p.id })).tables.some((t) => t.name === 'rollback_probe'))
      const id = targetId(p, database, 'reports')
      const selected = await run('connect', { id })
      assert.equal(selected.schema, 'reports')
      assert.equal(selected.tables.find((t) => t.name === 'latest').kind, 'view')
    }
    await run('disconnect', { id: p.id })
    console.log(
      'PASS',
      p.engine,
      'directory search, same-name tables, schema selection, session and transaction isolation',
    )
  } finally {
    await close()
  }
}
const { path, dispose } = fixture('work', 'e2e-distributed-')
try {
  const entries = []
  for (const engine of targets) {
    const config = await provision(engine)
    await check(config)
    entries.push(config)
  }
  testInstances(path, entries, ['db', 'sessions'], { DBSAIL_SCOPE_TEST: '1', DBSAIL_DIRECTORY_FIXTURES: '1' })
} finally {
  await closeInstances(ids, dispose)
}
