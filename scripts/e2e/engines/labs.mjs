// Additional disposable engines. Runs without any configured account.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { blankProfile, isSearch } from '../../../src/shared/model.ts'
import { Session } from '../../../src/server/session.ts'
import { docker, testInstances, chooseEngines, closeInstances } from '../containers.mjs'
import { fixture } from '../lifecycle.mjs'

// Keep the two additional JVMs opt-in. Test them one at a time on small hosts.
const plans = {
  elasticsearch: { image: 'elasticsearch:8.19.4', user: '', suite: 'explore', seed: true },
  opensearch: { image: 'opensearchproject/opensearch:2.19.3', user: '', suite: 'explore', seed: true },
  neo4j: { image: 'neo4j:5.26-community', user: 'neo4j', suite: 'explore', seed: true },
  questdb: { image: 'questdb/questdb:latest', user: 'admin', suite: 'explore', seed: true },
  prometheus: { image: 'prom/prometheus:v3.4.2', user: '', suite: 'metrics' },
  firebird: {
    image: 'firebirdsql/firebird:latest',
    user: 'reader',
    database: '/var/lib/firebird/data/sail.fdb',
    suite: 'firebird',
  },
}
const host = '127.0.0.1'
const targets = chooseEngines(
  plans,
  Object.keys(plans).filter((e) => !isSearch(e)),
)
const { path, dispose } = fixture('work', 'e2e-labs-')
const ids = []
const temp = (name, text) => {
  const p = join(path, name)
  writeFileSync(p, text, { mode: 0o600, flag: 'wx' })
  return p
}
const secret = () => randomBytes(13).toString('hex')
async function provision(engine) {
  const { user, image, database, seed } = plans[engine]
  const password = user ? secret() : ''
  const profile = { ...blankProfile(engine), host, user, name: engine }
  if (database) profile.database = database
  if (isSearch(engine)) profile.tls = false
  const env = {
    elasticsearch: {
      'discovery.type': 'single-node',
      'xpack.security.enabled': 'false',
      'xpack.ml.enabled': 'false',
      'ingest.geoip.downloader.enabled': 'false',
      ES_JAVA_OPTS: '-Xms384m -Xmx384m -XX:ActiveProcessorCount=2',
    },
    opensearch: {
      'discovery.type': 'single-node',
      DISABLE_INSTALL_DEMO_CONFIG: 'true',
      DISABLE_SECURITY_PLUGIN: 'true',
      OPENSEARCH_JAVA_OPTS: '-Xms512m -Xmx512m -XX:ActiveProcessorCount=2',
    },
    neo4j: {
      NEO4J_AUTH: 'neo4j/' + password,
      NEO4J_server_memory_heap_initial__size: '256M',
      NEO4J_server_memory_heap_max__size: '512M',
      NEO4J_server_memory_pagecache_size: '256M',
      NEO4J_dbms_usage__report_enabled: 'false',
    },
    questdb: {
      QDB_PG_USER: user,
      QDB_PG_PASSWORD: password,
      QDB_TELEMETRY_ENABLED: 'false',
      QDB_SHARED_WORKER_COUNT: '2',
    },
    prometheus: {},
    firebird: {
      FIREBIRD_ROOT_PASSWORD: secret(),
      FIREBIRD_DATABASE: 'sail.fdb',
      FIREBIRD_DATABASE_DEFAULT_CHARSET: 'UTF8',
      FIREBIRD_USER: user,
      FIREBIRD_PASSWORD: password,
    },
  }[engine]
  const port = profile.port
  const id = docker(
    [
      'create',
      '--pull=never',
      ...(isSearch(engine) ? ['--memory=1400m', '--cpus=2'] : []),
      '-p',
      host + '::' + port,
      ...Object.keys(env).flatMap((k) => ['-e', k]),
      image,
    ],
    env,
  )
  assert.match(id, /^[a-f0-9]{64}$/)
  ids.push(id)
  if (engine === 'prometheus') {
    const yaml = temp(
      'prometheus.yml',
      `global:
  scrape_interval: 1s
scrape_configs:
  - job_name: dbsail-lab
    static_configs:
      - targets: ['127.0.0.1:9090']
`,
    )
    docker(['cp', yaml, id + ':/etc/prometheus/prometheus.yml'])
  }
  docker(['start', id])
  const bound = docker(['port', id, port + '/tcp']).match(/^127\.0\.0\.1:(\d+)$/)
  assert.ok(bound)
  profile.port = Number(bound[1])
  for (let i = 0; ; i++) {
    const s = new Session({ ...profile }, password)
    try {
      const c = await s.connect()
      if (engine === 'prometheus') assert.ok(c.metrics.names.includes('up'))
      console.log('Ready', engine, c.version)
      break
    } catch (e) {
      if (i >= 75 || docker(['inspect', '--format', '{{.State.Running}}', id]) !== 'true') throw e
      await delay(700)
    } finally {
      await s.close().catch(() => {})
    }
  }
  if (seed) {
    const cfg = temp(engine + '.json', JSON.stringify({ engine, port: profile.port, user, password }))
    execFileSync(process.execPath, ['scripts/e2e/fixtures/seed-explorers.mjs', '--empty-local', cfg], {
      windowsHide: true,
      stdio: 'inherit',
    })
  }
  if (isSearch(engine)) profile.database = 'sail_*'
  return { profile, password }
}
try {
  const entries = []
  for (const engine of targets) entries.push(await provision(engine))
  testInstances(
    path,
    entries,
    targets.map((e) => plans[e].suite),
    { DBSAIL_EXPLORE_FIXTURES: '1' },
  )
} finally {
  await closeInstances(ids, dispose)
}
