import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { blankProfile, DEMO_ID } from '../../src/shared/model'
import { parseMongoQuery } from '../../src/server/drivers/explore/mongoQuery'
import { mongo } from '../fixtures/instances'
import { workspace } from '../fixtures/liveWorkspace'

const query = { collection: 'orders', filter: '', projection: '', sort: '', size: 25, offset: 0 }
test('MongoDB accepts a bounded predicate language, scalar-only projections and stable ordering', () => {
  const value = parseMongoQuery({
    ...query,
    filter:
      '{"$or":[{"price":{"$gte":{"$numberDecimal":"1.001"}}},{"items":{"$elemMatch":{"sku":{"$in":["a","b"]}}}}]}',
    projection: '{"_id":0,"customer.city":1}',
    sort: '{"quantity":-1}',
  })
  assert.deepEqual(value.sort, { quantity: -1, _id: 1 })
  assert.deepEqual(value.projection, { _id: 0, 'customer.city': 1 })
  assert.deepEqual(parseMongoQuery(query).filter, {})
  assert.deepEqual(parseMongoQuery({ ...query, sort: '{"_id":-1}' }).sort, { _id: -1 })
  for (const filter of [
    '[]',
    'true',
    'null',
    '{qty:1}',
    '{"$where":"function(){}"}',
    '{"x":{"$regex":"x"}}',
    '{"$expr":{}}',
    '{"$and":[{"a":{"$function":{}}}]}',
    '{"x":{"$code":"x"}}',
    '{"_id":{"$oid":"123"}}',
    '{"x":{"$date":"?"}}',
    '{"x":{"$date":{"$numberLong":"abc"}}}',
    '{"x":{"$numberLong":"9223372036854775808"}}',
    '{"x":{"$numberInt":"2147483648"}}',
    '{"x":{"$numberDecimal":1.2}}',
    '{"x":9007199254740993}',
    '{"x":1e999}',
    '{"x":{"$numberDouble":"3.14","a":1}}',
    '{"$oid":"000000000000000000000001"}',
    '{"__proto__":{}}',
    '{"constructor.a":{"b":1}}',
    '{"x\\u0000y":{}}',
    '{"x":' + '['.repeat(25) + '0' + ']'.repeat(25) + '}',
  ])
    assert.throws(() => parseMongoQuery({ ...query, filter }), filter)
  for (const projection of [
    '[]',
    '{"x":true}',
    '{"x":0,"y":1}',
    '{"x":{"$meta":"textScore"}}',
    '{"$where":1}',
  ])
    assert.throws(() => parseMongoQuery({ ...query, projection }))
  for (const sort of ['{"x":0}', '{"x":true}', '{"a.$where":-1}', '{"a":{}}'])
    assert.throws(() => parseMongoQuery({ ...query, sort }))
})
test('MongoDB rejects connection strings and foreign RPCs, scopes stored credentials to authSource', async (t) => {
  const { run, svc, close } = workspace()
  t.after(close)
  const initial = blankProfile('mongodb')
  assert.deepEqual(
    [initial.port, initial.database, initial.authDatabase, initial.readOnly],
    [27017, 'test', 'admin', true],
  )
  const profile = { ...initial, user: 'tester', readOnly: false }
  for (const host of [
    'example?tls=false',
    'one,two',
    'host:10001',
    'mongo@host',
    'mongodb://any',
    'file%2Esock',
    'a#opts',
  ])
    await assert.rejects(run('save', { profile: { ...profile, host } }), /主机名/)
  for (const authDatabase of ['x+y/:', 'test.foo', '%test?', '测试'.repeat(12)])
    await assert.rejects(run('save', { profile: { ...profile, authDatabase } }), /认证库名/)
  await assert.rejects(run('save', { profile: initial, password: 'invalid' }), /用户名/)
  await assert.rejects(
    run('save', {
      profile: {
        ...profile,
        ssh: { host: 'localhost', port: 22, user: 'u', auth: 'agent', fingerprint: 'invalid' },
      },
    }),
    /直连/,
  )
  const saved = await run('save', { profile, password: 'temporary' })
  assert.ok(saved.readOnly && saved.hasPassword)
  const next = await run('save', { profile: { ...saved, authDatabase: 'elsewhere' } })
  assert.equal(next.hasPassword, false)
  const id = DEMO_ID
  await run('connect', { id })
  await assert.rejects(run('mongoFind', { ...query, id }), /MongoDB/)
  const scope = { id, collection: 'orders', filter: '', projection: '', sort: '' }
  await assert.rejects(run('mongoCount', scope), /MongoDB/)
  await assert.rejects(run('mongoExport', { ...scope, name: 'orders', expected: 1 }), /MongoDB/)
  for (const patch of [
    { expected: 0 },
    { expected: 10000001 },
    { offset: 25 },
    { command: 'drop' },
    { name: ' ' },
  ]) {
    const invalid = await svc.request('mongoExport', { ...scope, name: 'orders', expected: 1, ...patch })
    assert.match(invalid.error ?? '', /参数无效/)
  }
  for (const extra of [
    { collection: '' },
    { pipeline: [] },
    { delete: true },
    { offset: -1 },
    { size: 101 },
    { sort: ' '.repeat(32769) },
  ])
    assert.match((await svc.request('mongoFind', { ...query, id, ...extra })).error ?? '', /参数无效/)
  assert.match(
    (await svc.request('mongoIndexes', { id, collection: 'orders', command: 'drop' })).error ?? '',
    /参数无效/,
  )
})

for (const input of mongo)
  test('MongoDB · live authorized collections, BSON roundtrip, paging, views and indexes', async (t) => {
    const { run, svc, close } = workspace()
    t.after(close)
    const { id, readOnly } = await run('save', input)
    assert.ok(readOnly)
    const info = await run('test', input)
    assert.match(info.version, /^MongoDB/)
    const catalog = await run('connect', { id })
    assert.deepEqual(catalog.tables, [])
    assert.ok(Array.isArray(catalog.collections))
    await assert.rejects(run('execute', { id, sql: 'SELECT 1', maxRows: 2, approved: true }), /不支持 SQL/)
    await assert.rejects(run('transaction', { id, action: 'begin' }), /只读/)
    await assert.rejects(run('import', { id, table: 'orders', columns: ['k'], rows: [['1']] }), /只读/)
    await assert.rejects(run('redisScan', { id, cursor: '0', pattern: '*' }), /Redis/)
    if (process.env.DBSAIL_MONGO_FIXTURES !== '1' || !['127.0.0.1', 'localhost'].includes(input.profile.host))
      return
    assert.deepEqual(info.databases, ['sailother', 'sailtest'])
    assert.equal(catalog.collections.find((c) => c.name === '已付款订单')?.type, 'view')
    const find = (options: Partial<typeof query> = {}) => run('mongoFind', { ...query, id, ...options })
    const page = await find()
    assert.equal(page.documents.length, 25)
    assert.equal(page.next, 25)
    const doc = JSON.parse(page.documents[0])
    assert.deepEqual(doc._id, { $oid: '000000000000000000000001' })
    assert.deepEqual(doc.externalId, { $numberLong: '9007199254740993' })
    assert.deepEqual(doc.quantity, { $numberInt: '1' })
    assert.deepEqual(doc.charge, { $numberDecimal: '1234567890123456.123456789012345678' })
    assert.deepEqual(doc.createdAt, { $date: { $numberLong: '1770271628009' } })
    assert.deepEqual(doc.thumbnail, { $binary: { base64: 'AP8C', subType: '00' } })
    assert.deepEqual(doc.pieces[0], { title: '文具 🚢', price: { $numberDouble: '12.75' } })
    const filter = JSON.stringify({
      _id: doc._id,
      externalId: doc.externalId,
      createdAt: doc.createdAt,
      charge: doc.charge,
      thumbnail: doc.thumbnail,
    })
    assert.deepEqual((await find({ filter })).documents, [page.documents[0]])
    assert.equal(JSON.parse((await find({ offset: page.next })).documents[0]).orderNo, 'SO-00026')
    const last = await find({ offset: 75 })
    assert.equal(last.documents.length, 8)
    assert.equal(last.next, undefined)
    const narrow = await find({
      filter: '{"customer.city":"杭州","quantity":{"$lt":10}}',
      projection: '{"_id":0,"orderNo":1}',
      sort: '{"quantity":-1}',
    })
    assert.deepEqual(
      narrow.documents.map((d) => JSON.parse(d)),
      [{ orderNo: 'SO-00007' }, { orderNo: 'SO-00004' }, { orderNo: 'SO-00001' }],
    )
    assert.equal((await find({ collection: '已付款订单', size: 100 })).documents.length, 42)
    assert.deepEqual((await find({ collection: 'empty' })).documents, [])
    await assert.rejects(find({ collection: 'large' }), /4 MiB/)
    assert.deepEqual((await find({ collection: 'large', projection: '{"summary":1,"_id":0}' })).documents, [
      '{"summary":"短"}',
    ])
    await assert.rejects(find({ filter: '{"$where":"true"}' }), /不支持/)
    await assert.rejects(find({ collection: 'unknown' }), /集合不存在/)
    const source = { id, collection: 'orders', filter: '', projection: '', sort: '' }
    assert.equal(await run('mongoCount', source), 83)
    const exportAll = async (args: typeof source, expected: number) => {
      const file = await run('mongoExport', { ...args, name: 'orders', expected })
      assert.ok(file?.token)
      assert.equal(file.rows, expected)
      const data = svc.takeDownload(file.token)
      assert.ok(data)
      try {
        assert.equal(svc.takeDownload(file.token), undefined)
        return JSON.parse(readFileSync(data.path, 'utf8'))
      } finally {
        await data.dispose()
      }
    }
    const whole = await exportAll(source, 83)
    assert.equal(whole.length, 83)
    assert.deepEqual(whole[0], doc)
    assert.equal(whole.at(-1).orderNo, 'SO-00083')
    const subset = {
      ...source,
      filter: '{"customer.city":"杭州","quantity":{"$lt":10}}',
      projection: '{"orderNo":1,"_id":0}',
      sort: '{"quantity":-1}',
    }
    assert.equal(await run('mongoCount', subset), 3)
    assert.deepEqual(
      await exportAll(subset, 3),
      narrow.documents.map((d) => JSON.parse(d)),
    )
    const large = await exportAll({ ...source, collection: 'large' }, 1)
    assert.equal(large[0].description.length, 1600000)
    await assert.rejects(run('mongoCount', { ...source, filter: '{"$where":"no"}' }), /不支持/)
    await assert.rejects(run('mongoExport', { ...source, name: 'orders', expected: 82 }), /文档数量/)
    await assert.rejects(run('mongoExport', { ...source, name: 'orders', expected: 84 }), /文档数量/)
    assert.deepEqual((await find({ size: 1 })).documents, [page.documents[0]])
    const batches = { ...source, collection: 'batches' }
    const multi = await exportAll(batches, 10003)
    assert.equal(multi.length, 10003)
    for (let n = 1; n <= 10003; n++) {
      assert.equal(multi[n - 1]._id.$numberInt, String(n))
      assert.equal(multi[n - 1].label, '测试文档 🚢 ' + String(n).padStart(5, '0'))
    }
    const pending = svc.request('mongoExport', { ...batches, name: 'stop', expected: 10003 })
    const task = await run('progress', { id })
    assert.ok(task?.taskId)
    for (let n = 0; n < 200; n++) {
      if ((await run('progress', { id }))?.done) break
      await delay(2)
    }
    await run('cancel', { id, taskId: task.taskId })
    const cancelled = await pending
    assert.match(cancelled.error ?? '', /取消/)
    assert.equal(cancelled.data, undefined)
    assert.equal(await run('progress', { id }), null)
    const indexes = await run('mongoIndexes', { id, collection: 'orders' })
    assert.deepEqual(indexes.map((i) => JSON.parse(i).name).sort(), ['_id_', 'city_quantity'])
    await assert.rejects(run('mongoIndexes', { id, collection: '已付款订单' }), /视图/)
    const sibling = await run('sibling', {
      id,
      name: 'Other',
      database: 'sailother',
      schema: '',
      remember: false,
    })
    assert.equal(sibling.authDatabase, 'admin')
    assert.ok(sibling.readOnly)
    await run('connect', { id: sibling.id })
    assert.match(
      (await run('mongoFind', { ...query, id: sibling.id, collection: 'notes' })).documents[0],
      /other database/,
    )
    assert.deepEqual((await find({ size: 1 })).documents, [page.documents[0]])
  })
