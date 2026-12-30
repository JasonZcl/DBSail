// Opt-in data for the inspector tests. Never use the application's connection
// list here. Supply a separate, temporary writer for one empty loopback server.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createClient } from '@redis/client'
import { MongoClient, BSON } from 'mongodb'

const [flag, configFile] = process.argv.slice(2)
if (flag !== '--empty-local' || !configFile)
  throw Error('用法 node scripts/e2e/fixtures/seed-inspectors.mjs --empty-local work/fixture-writer.json')
const config = JSON.parse(readFileSync(configFile, 'utf8'))
const { engine, port, user, password, authDatabase } = config
assert.ok(
  Object.keys(config).every((k) => ['engine', 'port', 'user', 'password', 'authDatabase'].includes(k)),
  '请单独配置本机空实例的写入账号',
)
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, '请填写本机测试端口')
assert.ok(
  typeof user === 'string' && user && typeof password === 'string' && password,
  '请提供专用测试账号和密码',
)

async function seedRedis() {
  const db = createClient({
    socket: { host: '127.0.0.1', port, reconnectStrategy: false, connectTimeout: 5000 },
    RESP: 2,
    username: user === 'default' ? undefined : user,
    password,
    disableClientInfo: true,
  })
  db.on('error', () => {})
  await db.connect()
  try {
    await db.select(1)
    assert.equal(await db.dbSize(), 0, 'Redis DB 1 必须为空')
    await db.select(0)
    assert.equal(await db.dbSize(), 0, 'Redis DB 0 必须为空')
    const all = []
    const seed = (...args) => all.push(db.sendCommand(args))
    seed('SET', 'dbsail:问候', '你好，库帆 🚢', 'EX', '86400')
    seed('SET', 'dbsail:plain', '{"order":"000012","price":12.35,"paid":true}')
    seed('SET', 'dbsail:empty', '')
    seed('SET', Buffer.from([0x41, 0xff, 0, 0x42]), Buffer.from([0xfe, 0xff, 0, 1]))
    seed('SET', '', 'blank key')
    seed('SET', 'dbsail:long', 'x'.repeat(65535) + '文末🚢')
    seed('SET', 'dbsail:escape\nSET a b', 'literal')
    for (let n = 1; n <= 110; n++) {
      const i = String(n).padStart(3, '0')
      seed('HSET', 'dbsail:hash', 'field' + i, '内容 ' + i)
      seed('RPUSH', 'dbsail:list', '列表 ' + i)
      seed('SADD', 'dbsail:set', '成员 ' + i)
      seed('ZADD', 'dbsail:scores', String(n * 0.5), '昵称 ' + i)
      seed('XADD', 'dbsail:stream', n + '-0', 'msg', '进度 ' + i, 'status', 'finished')
      seed('SET', 'demo:sku:' + i, i)
    }
    await Promise.all(all)
    assert.equal(await db.dbSize(), 122)
    await db.select(1)
    await db.set('dbsail:plain', 'database one')
  } finally {
    db.destroy()
  }
}
async function seedMongo() {
  const client = new MongoClient('mongodb://127.0.0.1:' + port, {
    directConnection: true,
    serverSelectionTimeoutMS: 5000,
    retryWrites: false,
    auth: { username: user, password },
    authSource: authDatabase || 'admin',
  })
  try {
    await client.connect()
    const db = client.db('sailtest')
    const other = client.db('sailother')
    for (const target of [db, other])
      assert.equal(
        (await target.listCollections({}, { nameOnly: true }).toArray()).length,
        0,
        target.databaseName + ' 必须为空',
      )
    const orders = await db.createCollection('orders')
    await orders.insertMany(
      Array.from({ length: 83 }, (_, i) => ({
        _id: new BSON.ObjectId((i + 1).toString(16).padStart(24, '0')),
        orderNo: 'SO-' + String(i + 1).padStart(5, '0'),
        customer: {
          name: ['周可', '蒋文博', '陈晓阳', '林茗'][i % 4],
          city: ['杭州', '成都', '上海'][i % 3],
        },
        quantity: i + 1,
        paid: i % 2 === 0,
        createdAt: new Date('2026-02-05T06:07:08.009Z'),
        charge: BSON.Decimal128.fromString('1234567890123456.123456789012345678'),
        externalId: BSON.Long.fromString('9007199254740993'),
        pieces: [{ title: '文具 🚢', price: 12.75 }],
        note: i % 3 === 0 ? null : '已确认',
        thumbnail: new BSON.Binary(Buffer.from([0, 0xff, 2])),
      })),
    )
    await orders.createIndex({ 'customer.city': 1, quantity: -1 }, { name: 'city_quantity' })
    await db.createCollection('已付款订单', { viewOn: 'orders', pipeline: [{ $match: { paid: true } }] })
    await db.createCollection('empty')
    const batches = db.collection('batches')
    await batches.insertMany(
      Array.from({ length: 10003 }, (_, n) => ({
        _id: n + 1,
        label: '测试文档 🚢 ' + String(n + 1).padStart(5, '0'),
      })),
    )
    await db.collection('large').insertOne({ description: '大'.repeat(1600000), summary: '短' })
    await other.collection('notes').insertOne({ text: 'other database' })
  } finally {
    await client.close()
  }
}
if (engine === 'redis') await seedRedis()
else if (engine === 'mongodb') await seedMongo()
else throw new Error('engine 仅支持 redis 或 mongodb')
console.log(engine + ' 本机测试数据已生成。')
