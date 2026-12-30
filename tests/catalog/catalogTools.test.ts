import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workspace } from '../fixtures/liveWorkspace'
import { spawnNode } from '../../src/server/bridge'
import { Service } from '../../src/server/service'
import { blankProfile, DEMO_ID, type Table } from '../../src/shared/model'
import { dictionaryText, dictionaryRows, valueScope } from '../../src/shared/catalog/catalogTools'
import { packConnections, unpackConnections, portable } from '../../src/shared/connections/portable'
import { formatJson } from '../../src/shared/jsonText'
import { obj, col } from '../../src/server/drivers/base'

test('Connection list transfer excludes secrets, sensitive transports and filesystem paths and rejects extra fields', () => {
  const p = {
    ...blankProfile('postgres'),
    name: '财务',
    env: 'prod' as const,
    password: 'secret',
    file: 'E:/lab/db.file',
    remembered: true,
    hasPassword: true,
    group: '账务',
    pinned: true,
  }
  const raw = packConnections([p])
  assert.doesNotMatch(raw, /secret|password|db.file|remembered|hasPassword|serverKey|authToken|ssh|keyFile/i)
  const [v] = unpackConnections(raw)
  assert.equal(v.group, '账务')
  assert.equal(v.pinned, true)
  assert.equal(v.readOnly, true)
  for (const patch of [
    { ca: 'certificate' },
    { serverKey: 'key' },
    { demo: true },
    { engine: 'sqlite' as const },
  ]) {
    assert.equal(portable({ ...p, ...patch }), false)
    assert.throws(() => packConnections([{ ...p, ...patch }]))
  }
  for (const patch of [
    { password: 'secret' },
    { engine: 'sqlite' },
    { env: ['prod'] },
    { tls: 'true' },
    { group: null },
    { authDatabase: null },
    { user: ' ' },
    { file: 'x' },
    { group: 'bad\nname' },
    { port: -1 },
  ]) {
    const data = JSON.parse(raw)
    Object.assign(data.connections[0], patch)
    assert.throws(() => unpackConnections(JSON.stringify(data)))
  }
  assert.throws(() => packConnections([p, p]), /同名/)
  assert.throws(() => unpackConnections(raw + ' '.repeat(2 * 1024 * 1024)), /2 MiB/)
})
test('Profile organization keeps an open database and transaction intact, and blocks credential or host changes', async (t) => {
  const { run, svc, close } = workspace()
  t.after(close)
  const profile = await run('save', {
    profile: { ...blankProfile('sqlite'), file: 'test.db', name: '工作区' },
    create: true,
  })
  const { id } = profile
  await run('connect', { id })
  await run('transaction', { id, action: 'begin' })
  const result = await run('organize', { id, group: '  Operations  ', pinned: true })
  assert.equal(result.group, 'Operations')
  assert.equal(result.pinned, true)
  assert.ok((await run('catalog', { id })).transaction)
  assert.equal((await svc.request('organize', { id, group: 'changed', host: 'other' })).ok, false)
  await run('transaction', { id, action: 'rollback' })
  const remote = await run('save', {
    profile: { ...blankProfile('postgres'), name: 'cloud' },
    password: 'transient',
  })
  assert.ok((await run('organize', { id: remote.id, group: 'research' })).hasPassword)
  const file = packConnections([
    { ...blankProfile('postgres'), name: 'cloud', host: 'different' },
    { ...blankProfile('neo4j'), name: 'graph' },
  ])
  const imported = await run('importProfiles', { file })
  assert.equal(imported.length, 1)
  assert.deepEqual(
    imported.map((p) => [p.name, p.hasPassword, p.readOnly]),
    [['graph', false, true]],
  )
  await assert.rejects(run('importProfiles', { file }), /未覆盖/)
  const profiles = (await run('init', undefined)).profiles
  assert.equal(profiles.find((p) => p.id === remote.id)?.host, remote.host)
  assert.equal(profiles.find((p) => p.id === id)?.group, 'Operations')
  assert.equal((await run('organize', { id, group: '' })).group, '')
  await assert.rejects(run('organize', { id: DEMO_ID, group: 'other' }))
})
test('Team profile import is atomic and applies the same allowed host list as manual connection creation', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-profiles-'))
  const service = new Service({
    user: 'team',
    mode: 'team',
    root,
    shared: join(root, 'team'),
    spawn: spawnNode,
    allowedHosts: ['127.0.0.1:5432'],
  })
  t.after(async () => {
    await service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const a = { ...blankProfile('postgres'), name: 'one' }
  const b = { ...blankProfile('elasticsearch'), name: 'two' }
  const result = await service.request('importProfiles', { file: packConnections([a, b]) })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error ?? '', /允许列表/)
  assert.equal((await service.request('importProfiles', { file: packConnections([a]) })).ok, true)
})
test('Value search uses existing browse filters and returns only bounded snippets while dictionary export reads schema only', async (t) => {
  const { run, close } = workspace()
  t.after(close)
  const id = DEMO_ID,
    catalog = await run('connect', { id })
  const values = await run('findValue', { id, table: 'customers', text: '林知夏' })
  assert.deepEqual(values.rows, [{ key: 'id=1', column: 'name', value: '林知夏' }])
  const city = await run('findValue', { id, table: 'customers', text: '上海', column: 'city' })
  assert.ok(city.rows.length)
  const page = await run('browse', { id, table: 'customers', size: 100, ...valueScope('上海', 'city') })
  assert.equal(page.count, city.rows.length)
  const found = await run('findValue', { id, table: 'orders', text: 'SO-' })
  assert.ok(found.more)
  assert.equal(found.rows.length, 10)
  const dict = dictionaryRows(catalog.tables)
  assert.equal(
    dict.rows.length,
    catalog.tables.reduce((n, t) => n + t.columns.length, 0),
  )
  assert.ok(dict.rows.some((r) => r.includes('customers.id')))
  assert.doesNotMatch(JSON.stringify(dict), /林知夏/)
  const odd: Table = {
    ...obj('query_log', 'table', '<b>intro</b>'),
    columns: [col('field|name', 'TEXT', { comment: '<x>\nline' })],
  }
  const md = dictionaryText('sqlite', catalog, [odd])
  assert.ok(md.includes('field\\|name') && md.includes('&lt;x&gt;<br>line'))
  assert.doesNotMatch(md, /<b>/)
})
test('JSON detail formatting retains exact numbers and falls back safely for deep documents', () => {
  const json = '{"n":9007199254740993,"d":0.120000000000000000001,"nested":[-0,1e309]}'
  const pretty = formatJson(json)
  for (const literal of ['9007199254740993', '0.120000000000000000001', '-0', '1e309'])
    assert.ok(pretty.includes(literal))
  assert.equal(formatJson('{broken}'), '{broken}')
  const deep = '['.repeat(1000) + ']'.repeat(1000)
  assert.equal(formatJson(deep), deep)
})
