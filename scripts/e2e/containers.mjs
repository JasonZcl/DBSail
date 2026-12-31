// Only for disposable database suites. A caller must create a fresh fixture
// and bind all configured instances to ephemeral loopback ports.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { globSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

export function docker(args, env = {}) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: 60000,
    env: { ...process.env, ...env },
  }).trim()
}

export function chooseEngines(plans, defaults = Object.keys(plans)) {
  const keys = Object.keys(plans)
  const flags = process.argv.slice(2).filter((arg) => arg !== '--services-only')
  for (const flag of flags) {
    if (!keys.some((engine) => flag === '--' + engine)) throw Error('Unknown engine option ' + flag)
  }
  const ids = flags.length ? keys.filter((engine) => flags.includes('--' + engine)) : defaults
  checkImages(ids.map((engine) => plans[engine].image))
  return ids
}

export function checkImages(images) {
  for (const image of images) {
    try {
      docker(['image', 'inspect', '--format', '{{.Id}}', image])
    } catch {
      throw Error('Check Docker and the local image ' + image)
    }
  }
}

export function testInstances(path, entries, suites, flags = {}) {
  assert.ok(
    entries.length &&
      entries.every(({ profile: p }) => p.host === '127.0.0.1' && Number.isInteger(p.port) && p.port > 0),
  )
  const config = join(path, 'instances.json')
  writeFileSync(config, JSON.stringify(entries), { mode: 0o600, flag: 'wx' })
  // Never inherit saved credentials, external service settings or paths to
  // previously installed executables from a terminal running these tests.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^DBSAIL_/i.test(name) || name === 'DBSAIL_CHROME'),
  )
  const run = (...args) =>
    execFileSync(process.execPath, args, {
      windowsHide: true,
      stdio: 'inherit',
      env: { ...env, ...flags, DBSAIL_TEST_CONFIG: config, DBSAIL_E2E_CONFIG: config },
    })
  const files = globSync('tests/**/*.test.ts')
  const selected = [...new Set(suites)].map((suite) => {
    const matches = files.filter((file) => basename(file) === suite + '.test.ts')
    assert.equal(matches.length, 1, 'Expected one test suite named ' + suite)
    return matches[0]
  })
  assert.ok(selected.length, 'Expected at least one database test suite')
  run('--import', 'tsx', '--test', '--test-concurrency=2', ...selected)
  if (flags.DBSAIL_DIRECTORY_FIXTURES === '1' && !process.argv.includes('--services-only'))
    run('scripts/e2e/local-sync.mjs', '--relational')
  if (!process.argv.includes('--services-only')) {
    run('scripts/e2e.mjs', '--engines', '--compact')
    run('scripts/e2e.mjs', '--engines', '--desktop')
  }
}

export async function closeInstances(ids, dispose) {
  const errors = []
  for (const id of ids) {
    try {
      assert.match(id, /^[a-f0-9]{64}$/)
      docker(['rm', '-f', '-v', id])
    } catch (error) {
      errors.push(error)
    }
  }
  await dispose()
  if (errors.length) throw new AggregateError(errors, 'Failed to close disposable databases')
}
