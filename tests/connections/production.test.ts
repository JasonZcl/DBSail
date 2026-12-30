import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workspace } from '../fixtures/liveWorkspace'
import { blankProfile, type Profile } from '../../src/shared/model'
import { productionTarget, productionNotice } from '../../src/shared/connections/production'
import { targetId, resolveTarget } from '../../src/shared/connections/connectionScope'

test('production confirmations follow the concrete target, not the connection nickname', () => {
  const p: Profile = {
    ...blankProfile('postgres'),
    id: 'prod',
    name: 'Sales',
    env: 'prod',
    database: '报表',
    schema: '月度',
    ssh: {
      host: 'tunnel.example',
      port: 22,
      user: 'agent',
      fingerprint: 'fingerprint',
      keyFile: 'private-key-path',
      auth: 'key',
    },
    ca: 'private-ca',
  }
  const key = productionTarget(p)!
  assert.deepEqual(productionNotice(p), {
    location: 'tunnel.example:22 → 127.0.0.1:5432',
    scope: '报表 / 月度',
    phrase: '报表 / 月度',
  })
  assert.doesNotMatch(key, /private|fingerprint/)
  assert.equal(productionTarget({ ...p, name: '重命名' }), key)
  for (const scope of [
    { id: 'other' },
    { database: 'test' },
    { schema: 'daily' },
    { host: '127.0.0.2' },
    { port: 5433 },
    { user: 'other' },
    { ssh: undefined },
    { engine: 'cockroachdb' as const },
  ])
    assert.notEqual(productionTarget({ ...p, ...scope }), key)
  assert.notEqual(productionTarget(p, 'a'), productionTarget(p, 'b'))
  const file = {
    ...blankProfile('sqlite'),
    env: 'prod' as const,
    database: 'sales.db',
    file: 'C:\\East\\sales.db',
  }
  assert.notEqual(productionTarget(file), productionTarget({ ...file, file: 'C:\\West\\sales.db' }))
  assert.equal(productionTarget({ ...p, env: 'dev' }), undefined)
  assert.equal(productionNotice({ ...p, env: 'dev' }), undefined)
  assert.equal(productionNotice({ ...p, readOnly: true }), undefined)
  for (const database of ['订单\n表', 'A'.repeat(100), 'abc\u202ez'])
    assert.equal(productionNotice({ ...p, database })?.phrase, 'PROD')
})

for (const engine of ['sqlite', 'duckdb'] as const) {
  test(
    engine + ' refuses unconfirmed production writes before touching rows, including imports and commit',
    async (t) => {
      const { run, close } = workspace()
      t.after(close)
      const p = await run('save', {
        profile: {
          ...blankProfile(engine),
          file: engine === 'sqlite' ? 'orders.db' : 'orders.duckdb',
          env: 'prod',
        },
        create: true,
      })
      const id = p.id,
        table = 'line',
        columns = ['id', 'name']
      const expected = /生产环境目标/
      const confirmedTarget = productionTarget(p)!
      const byTable = productionTarget(p, table)!
      const wrong = productionTarget(p, 'other')!
      await run('connect', { id })
      const execute = async (sql: string, target?: string, approved = false) => {
        const out = await run('execute', { id, sql, maxRows: 10, approved, confirmedTarget: target })
        for (const r of out.results) assert.ifError(r.error)
        return out.results.at(-1)!.rows
      }
      const read = () => execute('SELECT * FROM line ORDER BY id')
      const ddl = 'CREATE TABLE line(id INTEGER PRIMARY KEY,name VARCHAR(60))'
      await assert.rejects(execute(ddl), /确认高风险/)
      await assert.rejects(execute(ddl, undefined, true), expected)
      await assert.rejects(execute(ddl, wrong, true), expected)
      await execute(ddl, confirmedTarget, true)
      await execute('CREATE TABLE src(id INTEGER PRIMARY KEY,name VARCHAR(60))', confirmedTarget, true)
      await execute("INSERT INTO src VALUES(3,'three')", confirmedTarget, true)
      await run('catalog', { id })
      const apply = { id, table, changes: [{ action: 'insert' as const, values: { id: 1, name: 'one' } }] }
      await assert.rejects(run('apply', apply), expected)
      await assert.rejects(run('apply', { ...apply, confirmedTarget: wrong }), expected)
      const data = { id, table, columns, rows: [[2, 'two']] }
      await assert.rejects(run('import', data), expected)
      await assert.rejects(
        run('beginImport', { id, table, columns, expected: 1, confirmedTarget: wrong }),
        expected,
      )
      const transfer = {
        source: id,
        target: id,
        table: 'src',
        destination: table,
        mapping: columns.map((c) => ({ from: c, to: c })),
        limit: 20,
      }
      await assert.rejects(run('transfer', { ...transfer, confirmedTarget: wrong }), expected)
      assert.deepEqual(await read(), [])
      assert.equal(await run('apply', { ...apply, confirmedTarget: byTable }), 1)
      assert.equal(await run('import', { ...data, confirmedTarget: byTable }), 1)
      assert.equal(await run('transfer', { ...transfer, confirmedTarget: byTable }), 1)
      const { token } = await run('beginImport', {
        id,
        table,
        columns,
        expected: 1,
        confirmedTarget: byTable,
      })
      await run('importBatch', { id, token, offset: 0, rows: [[4, 'four']] })
      await run('finishImport', { id, token, offset: 1 })
      const before = [
        [1, 'one'],
        [2, 'two'],
        [3, 'three'],
        [4, 'four'],
      ]
      assert.deepEqual(await read(), before)
      assert.equal(await run('transaction', { id, action: 'begin' }), true)
      await execute('DELETE FROM line WHERE id=1', confirmedTarget, true)
      await assert.rejects(run('transaction', { id, action: 'commit' }), expected)
      await assert.rejects(run('transaction', { id, action: 'commit', confirmedTarget: wrong }), expected)
      assert.equal((await run('catalog', { id })).transaction, true)
      assert.equal(await run('transaction', { id, action: 'rollback' }), false)
      assert.deepEqual(await read(), before)
      await run('transaction', { id, action: 'begin' })
      await execute('DELETE FROM line WHERE id=1', confirmedTarget, true)
      assert.equal(await run('transaction', { id, action: 'commit', confirmedTarget }), false)
      assert.deepEqual(await read(), before.slice(1))
      await run('save', { profile: { ...p, readOnly: true } })
      await run('connect', { id })
      await assert.rejects(execute('DELETE FROM line', confirmedTarget, true), /只读/)
      await assert.rejects(run('apply', { ...apply, confirmedTarget: byTable }), /只读/)
      assert.deepEqual(await read(), before.slice(1))
    },
  )
}

test('production confirmation from the default schema cannot be reused after activating a sibling', async (t) => {
  const { run, close } = workspace()
  t.after(close)
  const p = await run('save', {
    profile: { ...blankProfile('duckdb'), file: 'sales.duckdb', env: 'prod' },
    create: true,
  })
  await run('connect', { id: p.id })
  const create = {
    id: p.id,
    sql: 'CREATE SCHEMA business',
    maxRows: 2,
    approved: true,
    confirmedTarget: productionTarget(p),
  }
  assert.ifError((await run('execute', create)).results[0].error)
  const id = targetId(p, p.database, 'business')
  const sibling = resolveTarget(p, id)!
  await run('pgBrowse', { id: p.id, database: p.database, schema: 'business' })
  await run('connect', { id })
  const args = { ...create, id, sql: 'CREATE TABLE numbers(id INTEGER PRIMARY KEY)' }
  await assert.rejects(run('execute', args), /生产环境目标/)
  assert.ifError(
    (await run('execute', { ...args, confirmedTarget: productionTarget(sibling) })).results[0].error,
  )
  const main = await run('catalog', { id: p.id })
  assert.equal(
    main.tables.some((t) => t.name === 'numbers'),
    false,
  )
  assert.equal(
    (await run('catalog', { id })).tables.some((t) => t.name === 'numbers'),
    true,
  )
})
