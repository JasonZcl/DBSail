import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { spawnNode } from '../src/server/bridge'
import { Service } from '../src/server/service'
import {
  blankProfile,
  DEMO_ID,
  MAX_TRANSFER,
  type Params,
  type Output,
  type Method,
  type Credentials,
  type Transfer,
  type Browse,
} from '../src/shared/model'
import { quote } from '../src/shared/sql'
import { asChange } from '../src/shared/match'

async function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-stream-'))
  const svc = new Service({ mode: 'local', user: 'test', root, shared: join(root, 'team'), spawn: spawnNode })
  t.after(async () => {
    await svc.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 120 })
  })
  const run = async <M extends Method>(method: M, payload: Params<M>): Promise<Output<M>> => {
    const result = await svc.request(method, payload)
    assert.equal(result.ok, true, result.error)
    return result.data as Output<M>
  }
  const sql = async (id: string, sql: string) => {
    const res = await run('execute', { id, sql, approved: true, maxRows: 50 })
    for (const item of res.results) assert.ifError(item.error)
    return res.results[0].rows
  }
  const target = (
    await run('save', {
      profile: { ...blankProfile('sqlite'), name: 'target', file: 'target.db' },
      create: true,
    })
  ).id
  await run('connect', { id: DEMO_ID })
  await run('connect', { id: target })
  return { run, sql, svc, target, root }
}
const source = DEMO_ID
const table = 'bulk_src'
const transfer: Omit<Transfer, 'target'> = {
  source,
  table,
  destination: 'bulk_dst',
  mapping: ['id', 'code', 'content'].map((name) => ({ from: name, to: name })),
  limit: MAX_TRANSFER,
}
const schema = ' (id INTEGER PRIMARY KEY,code TEXT,content TEXT)'
const view: Browse = {
  table,
  filters: [],
  sort: { column: 'id', desc: false },
  offset: 100,
  size: 100,
  search: '',
}
async function prepare(ctx: Awaited<ReturnType<typeof workspace>>, count: number, width: number) {
  const { sql, run, target } = ctx
  await sql(source, 'CREATE TABLE bulk_src' + schema)
  await sql(
    source,
    `WITH RECURSIVE seq(x) AS(VALUES(1) UNION ALL SELECT x+1 FROM seq WHERE x<${count})
  INSERT INTO bulk_src SELECT x,printf('%08d',x),CASE WHEN x%11=0 THEN NULL ELSE '传输,🚢''" '||printf('%0${width}d', x) END FROM seq`,
  )
  await sql(target, 'CREATE TABLE bulk_dst' + schema)
  await run('catalog', { id: source })
  await run('catalog', { id: target })
}
test('Transfer streams more than 24 MiB, uses the filtered view across all pages and validates the final batch', async (t) => {
  const ctx = await workspace(t)
  const { sql, run, svc, target } = ctx
  const count = 120003
  await prepare(ctx, count, 244)
  const args = { ...transfer, target, expected: count }
  assert.equal(await run('transfer', args), count)
  assert.deepEqual(await sql(target, 'SELECT COUNT(*),COUNT(content),MAX(code) FROM bulk_dst'), [
    [count, count - Math.floor(count / 11), '00120003'],
  ])
  assert.deepEqual(
    await sql(target, 'SELECT * FROM bulk_dst WHERE id IN (1,11,120003) ORDER BY id'),
    await sql(source, 'SELECT * FROM bulk_src WHERE id IN (1,11,120003) ORDER BY id'),
  )
  await sql(target, 'DELETE FROM bulk_dst WHERE id < 120003')
  const fail = await svc.request('transfer', { ...args, sourceView: view })
  assert.equal(fail.ok, false)
  assert.match(fail.error!, /120001|120003/)
  assert.deepEqual(await sql(target, 'SELECT id FROM bulk_dst'), [[count]])
  const filtered: Transfer = {
    ...args,
    sourceView: { ...view, filters: [{ column: 'id', op: 'lte', value: '2345' }] },
    expected: 2345,
  }
  assert.equal((await svc.request('transfer', { ...filtered, expected: 2344 })).ok, false)
  assert.equal((await svc.request('transfer', { ...filtered, limit: 2000 })).ok, false)
  assert.deepEqual(await sql(target, 'SELECT id FROM bulk_dst'), [[count]])
  assert.equal(await run('transfer', filtered), 2345)
  await sql(source, 'CREATE TABLE local_dst' + schema)
  await run('catalog', { id: source })
  assert.equal(await run('transfer', { ...filtered, target: source, destination: 'local_dst' }), 2345)
  assert.deepEqual(await sql(source, 'SELECT COUNT(*), MIN(id),MAX(id) FROM local_dst'), [[2345, 1, 2345]])
  assert.deepEqual(await sql(target, 'SELECT COUNT(*) FROM bulk_dst'), [[2346]])
})
test('Cancelling a running task rolls back the full batch and leaves both connections reusable', async (t) => {
  const ctx = await workspace(t)
  const { sql, run, svc, target } = ctx
  await prepare(ctx, 55000, 36)
  const pending = svc.request('transfer', { ...transfer, target })
  const started = await run('progress', { id: source })
  assert.equal(started?.kind, 'transfer')
  assert.equal((await run('progress', { id: target }))?.taskId, started!.taskId)
  assert.equal((await svc.request('catalog', { id: source })).ok, false)
  assert.equal((await svc.request('disconnect', { id: target })).ok, false)
  await run('cancel', { id: source, taskId: randomUUID() })
  for (let tries = 0; tries < 600; tries++) {
    const current = await run('progress', { id: source })
    assert.ok(current)
    if (current.done >= 1000) break
    await pause(7)
  }
  assert.ok((await run('progress', { id: source }))!.done >= 1000)
  await run('cancel', { id: target, taskId: started!.taskId })
  const result = await pending
  assert.equal(result.ok, false)
  assert.match(result.error!, /取消/)
  assert.equal(await run('progress', { id: source }), null)
  assert.equal(await run('progress', { id: target }), null)
  assert.deepEqual(await sql(target, 'SELECT COUNT(*) FROM bulk_dst'), [[0]])
  assert.deepEqual(await sql(source, 'SELECT COUNT(*) FROM bulk_src'), [[55000]])
})
const external: Credentials[] = process.env.DBSAIL_TEST_CONFIG
  ? JSON.parse(readFileSync(process.env.DBSAIL_TEST_CONFIG, 'utf8'))
  : []
if (external.length)
  test('Multi-batch filtered cursors, transactional failures, and cancellation across real database engines', async (t) => {
    const ctx = await workspace(t)
    const { sql, run, svc, target } = ctx
    const count = 31007
    await prepare(ctx, count, 36)
    let current = source,
      from = table
    const cleanup: { id: string; drop: string }[] = []
    try {
      for (const db of external) {
        const { id, engine } = await run('save', db)
        await run('connect', { id })
        const name = 'sail_bulk_' + randomBytes(6).toString('hex')
        const q = quote(engine, name)
        await sql(id, 'CREATE TABLE ' + q + schema)
        cleanup.push({ id, drop: 'DROP TABLE IF EXISTS ' + q })
        await run('catalog', { id })
        const args: Transfer = {
          ...transfer,
          source: current,
          table: from,
          target: id,
          destination: name,
          expected: count,
          sourceView: { ...view, table: from, filters: [{ column: 'id', op: 'gte', value: '1' }] },
        }
        assert.equal(await run('transfer', args), count)
        assert.equal(Number((await sql(id, 'SELECT COUNT(*) FROM ' + q))[0][0]), count)
        const summary = await run('compareRows', args)
        assert.equal(summary.count.same, count)
        assert.equal(summary.changes.length, 0)
        const duplicate = await svc.request('transfer', args)
        assert.equal(duplicate.ok, false)
        assert.equal(Number((await sql(current, 'SELECT 7'))[0][0]), 7)
        assert.equal(Number((await sql(id, 'SELECT COUNT(*) FROM ' + q))[0][0]), count)
        const pending = svc.request('transfer', {
          ...args,
          source: id,
          target,
          destination: transfer.destination,
          table: name,
          sourceView: { ...args.sourceView!, table: name },
        })
        for (let i = 0; i < 600; i++) {
          const info = await run('progress', { id })
          if (!info || info.done >= 1000) break
          await pause(7)
        }
        await run('cancel', { id })
        const canceled = await pending
        assert.match(canceled.error || '', /取消/)
        assert.deepEqual(await sql(target, 'SELECT COUNT(*) FROM bulk_dst'), [[0]])
        assert.equal(Number((await sql(id, 'SELECT 1'))[0][0]), 1)
        current = id
        from = name
      }
      assert.equal(
        await run('transfer', { ...transfer, source: current, table: from, target, expected: count }),
        count,
      )
      assert.deepEqual(
        await sql(target, 'SELECT * FROM bulk_dst WHERE id IN (1,11,31007) ORDER BY id'),
        await sql(source, 'SELECT * FROM bulk_src WHERE id IN (1,11,31007) ORDER BY id'),
      )
    } finally {
      for (const { id, drop } of cleanup) await sql(id, drop)
    }
  })

test('Row comparison handles composite keys, preserves target-only records and rejects concurrent updates atomically', async (t) => {
  const { sql, run, svc, target } = await workspace(t)
  const spec = ' (code TEXT,region INTEGER,amount NUMERIC,note TEXT,PRIMARY KEY (region,code))'
  await sql(source, 'CREATE TABLE bulk_src' + spec)
  await sql(target, 'CREATE TABLE bulk_dst' + spec)
  await sql(source, "INSERT INTO bulk_src VALUES ('a/1',1,12.5,NULL),('b',2,4,'改动'),('003',1,1.00,'相同')")
  await sql(target, "INSERT INTO bulk_dst VALUES ('b',2,1,NULL),('old',2,0,'保留'),('003',1,1,'相同')")
  for (const id of [source, target]) await run('catalog', { id })
  const args = { source, table: 'bulk_src', target, destination: 'bulk_dst' }
  const first = await run('compareRows', args)
  assert.deepEqual(first.count, { source: 3, target: 3, insert: 1, update: 1, onlyTarget: 1, same: 1 })
  assert.deepEqual(first.changes.find((x) => x.action === 'update')?.values, { amount: 4, note: '改动' })
  assert.throws(() => asChange(first.changes.find((x) => x.action === 'onlyTarget')!))
  const changes = first.changes
    .filter((x) => x.action !== 'onlyTarget')
    .map(asChange)
    .reverse()
  await sql(target, "UPDATE bulk_dst SET amount=2 WHERE code='b'")
  assert.equal((await svc.request('apply', { id: target, table: 'bulk_dst', changes })).ok, false)
  assert.deepEqual(await sql(target, 'SELECT count(*) FROM bulk_dst'), [[3]])
  const second = await run('compareRows', args)
  await run('apply', {
    id: target,
    table: 'bulk_dst',
    changes: second.changes.filter((x) => x.action !== 'onlyTarget').map(asChange),
  })
  const last = await run('compareRows', args)
  assert.deepEqual(last.count, { source: 3, target: 4, insert: 0, update: 0, onlyTarget: 1, same: 3 })
  assert.deepEqual(await sql(target, "SELECT note FROM bulk_dst WHERE code='old'"), [['保留']])
  assert.equal((await svc.request('compareRows', { ...args, source: target, table: 'bulk_dst' })).ok, false)
})
for (const db of external.filter((db) => db.profile.engine === 'mysql' || db.profile.engine === 'mariadb'))
  test(
    db.profile.engine + ' rolls back non-strict truncation warnings for imports, transfers and grid changes',
    async (t) => {
      const { sql, run, svc } = await workspace(t)
      const { id, engine } = await run('save', db)
      await run('connect', { id })
      const name = 'sail_short_' + randomBytes(6).toString('hex')
      const q = quote(engine, name)
      await sql(id, 'CREATE TABLE ' + q + ' (id INT PRIMARY KEY, code VARCHAR(2)) ENGINE=InnoDB')
      try {
        await sql(id, "SET SESSION sql_mode=''")
        await run('catalog', { id })
        const checkEmpty = async () =>
          assert.equal(Number((await sql(id, 'SELECT COUNT(*) FROM ' + q))[0][0]), 0)
        const columns = ['id', 'code']
        const rows = [
          [1, 'OK'],
          [2, 'longer than two'],
        ]
        const imported = await svc.request('import', { id, table: name, columns, rows })
        assert.match(imported.error || '', /写入警告/)
        await checkEmpty()
        const applied = await svc.request('apply', {
          id,
          table: name,
          changes: rows.map(([id, code]) => ({ action: 'insert', values: { id, code } })),
        })
        assert.match(applied.error || '', /写入警告/)
        await checkEmpty()
        await sql(source, 'CREATE TABLE bulk_src (id INT,code TEXT)')
        await sql(source, "INSERT INTO bulk_src VALUES (1,'OK'),(2,'longer than two')")
        await run('catalog', { id: source })
        const copied = await svc.request('transfer', {
          ...transfer,
          target: id,
          destination: name,
          mapping: transfer.mapping.slice(0, 2),
          expected: 2,
        })
        assert.match(copied.error || '', /写入警告/)
        await checkEmpty()
        const direct = await run('execute', {
          id,
          sql: 'INSERT INTO ' + q + " VALUES(1,'longer')",
          approved: true,
          maxRows: 10,
        })
        assert.equal(direct.results[0].warningCount, 1)
        assert.deepEqual(await sql(id, 'SELECT code FROM ' + q), [['lo']])
      } finally {
        await sql(id, 'DROP TABLE IF EXISTS ' + q)
      }
    },
  )
