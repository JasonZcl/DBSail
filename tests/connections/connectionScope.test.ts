import { test } from 'node:test'
import { CatalogReads } from '../../src/ui/catalog/catalogReads'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { col, obj } from '../../src/server/drivers/base'
import { Store } from '../../src/server/store'
import { createSql, newColumn } from '../../src/shared/catalog/design'
import { pageSql, changeSql, insertScript, tableName } from '../../src/shared/sql/statements'
import { blankProfile, type Profile } from '../../src/shared/model'
import {
  isSource,
  liveTarget,
  rebaseTarget,
  storedTarget,
  databaseKey,
  targetScope,
  targetId,
  resolveTarget,
  sourceId,
  validSessionId,
} from '../../src/shared/connections/connectionScope'
import { validate } from '../../src/server/validation'
import { pageTransactions, WebTransactions } from '../../src/server/web/webTransactions'
import { CatalogReaders } from '../../src/server/catalog/catalogReaders'
import { Bridge, type Channel } from '../../src/server/bridge'

const source: Profile = {
  ...blankProfile('postgres'),
  id: 'local-9_pg',
  name: 'PostgreSQL',
  env: 'prod',
  readOnly: true,
  tls: true,
  ssh: { host: 'jump.example.test', user: 'tester', port: 22, auth: 'agent', fingerprint: '' },
}

test('PostgreSQL targets retain one source and round-trip quoted names without ambiguous delimiters', () => {
  assert.equal(targetId(source, source.database, source.schema), source.id)
  assert.equal(resolveTarget(source, source.id), source)
  assert.equal(targetScope(source.id), undefined)
  const names = [
    'sales/a.b',
    'public',
    ' "report" ~: ',
    '世界 🌏',
    'constructor',
    '__proto__',
    '\ufeffMixedCase',
    'x'.repeat(512),
  ]
  const targets = new Set<string>()
  for (const database of names)
    for (const schema of names) {
      const id = targetId(source, database, schema)
      assert.equal(isSource(id), false)
      assert.ok(validSessionId(id))
      assert.equal(sourceId(id), source.id)
      assert.deepEqual(targetScope(id), { source: source.id, database, schema })
      assert.equal(databaseKey(id, database), databaseKey(source.id, database))
      const target = resolveTarget(source, id)
      assert.deepEqual(target, {
        ...source,
        id,
        name: source.name + ' · ' + database + ' / ' + schema,
        database,
        schema,
      })
      targets.add(id)
    }
  assert.equal(targets.size, names.length ** 2)
  assert.equal(source.schema, 'public')
  assert.equal(source.database, 'postgres')
})

test('Scoped keys reject non-PostgreSQL engines, other sources and malformed or ambiguous encodings', () => {
  const id = targetId(source, 'accounts', 'sales')
  assert.equal(resolveTarget({ ...source, id: 'other' }, id), undefined)
  assert.equal(resolveTarget({ ...source, engine: 'mysql' }, id), undefined)
  assert.equal(resolveTarget({ ...source, engine: 'cockroachdb' }, id), undefined)
  for (const bad of [
    '',
    '~41~42',
    'a~41',
    'a~~42',
    'a~41~',
    'a~41~42~43',
    'a~41~4Z',
    'a~af~42',
    'a~00~42',
    'a~4A~42',
    'a~eda080~42',
    'a~41~f',
    'a~c1bf~42',
    'x'.repeat(81) + '~41~42',
    'a~' + '41'.repeat(513) + '~42',
  ]) {
    assert.equal(targetScope(bad), undefined)
    assert.equal(validSessionId(bad), false)
    assert.throws(() => validate('connect', { id: bad }))
  }
})

test('Only the saved source accepts configuration edits and directory requests cannot change the endpoint', () => {
  const id = targetId(source, 'accounts', 'sales')
  const browse = { id: source.id, database: 'accounts', schema: 'sales' }
  assert.deepEqual(validate('pgBrowse', browse), browse)
  assert.deepEqual(validate('connect', { id }), { id })
  assert.deepEqual(validate('disconnect', { id }), { id })
  assert.doesNotThrow(() =>
    validate('compareRows', { source: id, table: 'x', target: source.id, destination: 'x' }),
  )
  assert.doesNotThrow(() => validate('save', { profile: source }))
  for (const method of ['save', 'test']) assert.throws(() => validate(method, { profile: { ...source, id } }))
  for (const method of ['organize', 'remove']) assert.throws(() => validate(method, { id }))
  for (const bad of [
    { id },
    { port: 123 },
    { host: 'elsewhere.example.test' },
    { password: 'secret' },
    { user: 'other' },
    { schema: '' },
    { database: '' },
    { schema: 'a\0b' },
    { database: 'a\0b' },
    { auto: 1 },
  ]) {
    assert.throws(() => validate('pgBrowse', { ...browse, ...bad }))
  }
})

test('Page transaction ownership is isolated by source, database and schema', () => {
  const id = targetId(source, 'accounts', 'public')
  const other = targetId(source, 'accounts', 'sales')
  const accounts = targetId(source, 'other', 'public')
  const tx = new WebTransactions()
  tx.claim(id, {})
  const owner = pageTransactions.parse({ [id]: tx.state(id).ticket })!
  assert.ok(owner[id])
  assert.equal(tx.check(id, owner), undefined)
  assert.equal(tx.check(id, {})?.code, 'TX_BUSY')
  for (const key of [source.id, other, accounts]) assert.equal(tx.check(key, owner), undefined)
  tx.clear(id)
  assert.equal(tx.check(id, owner)?.code, 'TX_CHANGED')
  assert.equal(pageTransactions.safeParse({ 'bad~': randomUUID() }).success, false)
})

test('PostgreSQL directory workers are bounded, reusable and never evict an adopted SQL session', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pool = new CatalogReaders()
  const closed: string[] = []
  function reader(label: string) {
    return { close: () => closed.push(label) } as unknown as Bridge
  }
  const key = (db: string) => databaseKey(source.id, db)
  const promoted = reader('a')
  pool.park(key('a'), promoted)
  assert.equal(pool.take(key('a')), promoted)
  assert.equal(pool.take(key('a')), undefined)
  for (const name of ['b', 'c', 'd', 'e', 'f']) pool.park(key(name), reader(name))
  assert.deepEqual(closed, ['b'])
  pool.park(key('c'), reader('new-c'))
  assert.deepEqual(closed, ['b', 'c'])
  t.mock.timers.tick(59999)
  assert.equal(closed.length, 2)
  t.mock.timers.tick(1)
  assert.deepEqual(closed.sort(), ['b', 'c', 'd', 'e', 'f', 'new-c'])
  pool.park(key('z'), reader('z'))
  const other = reader('other')
  pool.park(databaseKey('another', 'z'), other)
  pool.close(source.id)
  assert.equal(closed.at(-1), 'z')
  pool.forget(other)
  t.mock.timers.tick(60000)
  assert.equal(closed.includes('other'), false)
  assert.equal(closed.includes('a'), false)
})

test('Changing a PostgreSQL default moves the entry alias without redirecting other work', () => {
  const next = { ...source, database: 'warehouse', schema: 'reports' }
  const previous = storedTarget(source)
  assert.notEqual(previous, source.id)
  assert.equal(liveTarget(source, previous), source.id)
  const reports = targetId(source, next.database, next.schema)
  assert.equal(storedTarget(next), reports)
  assert.equal(rebaseTarget(source, next, source.id), previous)
  assert.equal(rebaseTarget(source, next, reports), source.id)
  assert.equal(rebaseTarget(next, source, previous), source.id)
  const other = targetId(source, 'sales / a.b', '月"度')
  assert.equal(rebaseTarget(source, next, other), other)
  assert.equal(storedTarget(resolveTarget(source, other)!), other)
  const foreign = storedTarget({ ...source, id: 'another' })
  assert.equal(rebaseTarget(source, next, foreign), foreign)
  assert.equal(liveTarget(source, foreign), foreign)
  const mysql = { ...source, engine: 'mysql' as const, schema: '' }
  assert.notEqual(storedTarget(mysql), source.id)
  assert.equal(liveTarget(mysql, storedTarget(mysql)), source.id)
  assert.equal(storedTarget({ ...source, engine: 'sqlite' }), source.id)
})

test('Only legacy private PostgreSQL scripts and history are pinned on an entry change', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-pg-references-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new Store(root, join(root, 'shared'), 'analyst')
  const original = { name: 'Archive', sql: 'SELECT 42', profileId: source.id, shared: false }
  const first = store.saveScript(original)
  const named = store.saveScript({
    ...original,
    name: 'Named',
    profileId: targetId(source, 'warehouse', 'reports'),
  })
  const other = store.saveScript({ ...original, name: 'Elsewhere', profileId: 'another' })
  const shared = store.saveScript({ ...original, name: 'Public', shared: true })
  const entry = {
    id: randomUUID(),
    profile: source.id,
    name: source.name,
    sql: 'SELECT 41',
    time: 123,
    duration: 1,
    count: 1,
  }
  const otherEntry = { ...entry, id: randomUUID(), profile: 'another' }
  store.record([entry, otherEntry])
  store.pinSourceReferences(source, { ...source, name: 'Renamed' })
  assert.deepEqual(store.history(), [entry, otherEntry])
  const next = { ...source, database: 'warehouse', schema: 'reports' }
  store.pinSourceReferences(source, next)
  store.pinSourceReferences(next, source)
  const pinned = storedTarget(source)
  assert.deepEqual(store.history(), [
    { ...entry, profile: pinned, name: source.name + ' · postgres / public' },
    otherEntry,
  ])
  for (const item of [first, named, other, shared]) {
    const actual = store.library().find((s) => s.id === item.id)
    assert.deepEqual(actual, {
      ...JSON.parse(JSON.stringify(item)),
      ...(item === first ? { profileId: pinned } : {}),
    })
  }
})

test('PostgreSQL grid, export, generated DDL and edit SQL always quote the schema and table separately', () => {
  const table = obj('order.items', 'table')
  table.schema = 'Sales / a"b'
  table.columns = [col('id', 'integer', { pk: true })]
  const expected = '"Sales / a""b"."order.items"'
  assert.equal(tableName('postgres', table.name, table.schema), expected)
  assert.equal(tableName('postgres', table.name), '"order.items"')
  assert.equal(tableName('sqlite', table.name, table.schema), '"order.items"')
  const data = pageSql('postgres', table, { table: table.name, search: '', filters: [], offset: 0, size: 20 })
  for (const sql of [data.sql, data.all(['id']), data.count, data.sample(['id'])])
    assert.ok(sql.includes(' FROM ' + expected))
  for (const action of ['insert', 'update', 'delete'] as const) {
    const query = changeSql('postgres', table, {
      action,
      values: action === 'delete' ? {} : { id: 2 },
      original: [1],
    })
    assert.ok(
      query.sql.startsWith(
        { insert: 'INSERT INTO ', update: 'UPDATE ', delete: 'DELETE FROM ' }[action] + expected,
      ),
    )
  }
  assert.ok(
    insertScript('postgres', table.name, ['id'], [[1]], table.schema).startsWith('INSERT INTO ' + expected),
  )
  assert.ok(
    createSql('postgres', table.name, [newColumn('postgres', true)], table.schema).startsWith(
      'CREATE TABLE ' + expected,
    ),
  )
})

test('An explorer read allows just one following action and never replays after cancel or disconnect', async () => {
  let reply!: Parameters<Channel['onMessage']>[0]
  let exit!: () => void
  const posted: string[] = []
  const worker = new Bridge(
    () => ({
      onMessage: (fn) => {
        reply = fn
      },
      onExit: (fn) => {
        exit = fn
      },
      post: (info) => {
        posted.push((info as { method: string }).method)
      },
      kill: () => {},
    }),
    'postgres',
    () => {},
  )
  const read = worker.request('pgBrowse', {})
  const run = worker.request('execute', {})
  assert.throws(() => worker.request('execute', {}))
  assert.deepEqual(posted, ['pgBrowse'])
  reply({ ok: true })
  await read
  assert.deepEqual(posted, ['pgBrowse', 'execute'])
  assert.throws(() => worker.request('execute', {}))
  reply({ ok: true, data: 42 })
  assert.equal(await run, 42)
  const next = worker.request('pgBrowse', {})
  const canceled = worker.request('execute', {})
  worker.cancel()
  await assert.rejects(canceled, /取消|cancel/i)
  reply({ ok: true })
  await next
  assert.deepEqual(posted, ['pgBrowse', 'execute', 'pgBrowse'])
  const failed = Promise.allSettled([worker.request('pgBrowse', {}), worker.request('execute', {})])
  reply({ ok: false, code: 'DISCONNECTED' })
  for (const r of await failed) {
    assert.equal(r.status, 'rejected')
    assert.equal(r.reason.code, 'DISCONNECTED')
  }
  assert.equal(posted.filter((method) => method === 'execute').length, 1)
  exit()
  await worker.exited
})

test('Expanding a schema, loading SQL suggestions and searching use at most four readers and never race on the same database', async () => {
  const queue = new CatalogReads()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const started: string[] = []
  const reader = (id: string, db: string, name: string, fail = false) =>
    queue.run(id, db, async () => {
      started.push(name)
      await gate
      if (fail) throw Error('access revoked')
      return name
    })
  const same = [
    assert.rejects(reader('a', 'one', 'expand', true), /revoked/),
    reader('a', 'one', 'complete'),
    reader('a', 'one', 'search'),
  ]
  const other = [
    reader('b', 'one', 'different source'),
    reader('a', 'two', 'two'),
    reader('a', 'three', 'three'),
    reader('a', 'four', 'four'),
  ]
  assert.deepEqual(started, ['expand', 'different source', 'two', 'three'])
  release()
  await Promise.all([...same, ...other])
  assert.deepEqual(
    started.filter((v) => ['expand', 'complete', 'search'].includes(v)),
    ['expand', 'complete', 'search'],
  )
  assert.equal(new Set(started).size, 7)
  assert.equal(await reader('a', 'one', 'again'), 'again')
})
