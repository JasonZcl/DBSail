// Write only to a new, disposable loopback service. Never consume a DBSail
// profile, accept a host, change user permissions, or remove existing data.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import pg from 'pg'
import neo4j from 'neo4j-driver'

const [flag, file] = process.argv.slice(2)
if (flag !== '--empty-local' || !file)
  throw Error('用法 node scripts/e2e/fixtures/seed-explorers.mjs --empty-local work/fixture-writer.json')
const config = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
assert.ok(
  Object.keys(config).every((k) => ['engine', 'port', 'user', 'password'].includes(k)),
  '请单独配置空实例的写入账号',
)
const { engine, port, user = '', password = '' } = config
assert.ok(Number.isInteger(port) && port >= 1 && port <= 65535, '请填写本机端口')
assert.ok(typeof user === 'string' && typeof password === 'string' && (!password || user), '账号格式不正确')
const host = '127.0.0.1'
async function seedSearch() {
  const base = 'http://' + host + ':' + port
  async function request(path, method = 'GET', body) {
    const bulk = typeof body === 'string'
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(user ? { Authorization: 'Basic ' + Buffer.from(user + ':' + password).toString('base64') } : {}),
        ...(body ? { 'Content-Type': bulk ? 'application/x-ndjson' : 'application/json' } : {}),
      },
      body: bulk ? body : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    })
    if (!res.ok) throw new Error(method + ' ' + path + ' 返回 HTTP ' + res.status)
    const data = await res.json()
    if (data.errors) throw new Error('写入部分失败，请改用全新测试实例。')
    return data
  }
  const info = await request('/')
  assert.ok(
    info?.version?.number && (info.version.distribution === 'opensearch') === (engine === 'opensearch'),
    '请检查引擎类型',
  )
  const objects = await request('/_resolve/index/*?expand_wildcards=all')
  const names = [...objects.indices, ...(objects.aliases || []), ...(objects.data_streams || [])]
  assert.ok(
    names.every((x) => x.name.startsWith('.') && !x.name.includes('sail_')),
    '仅允许空的本机测试集群',
  )
  const settings = { number_of_shards: 1, number_of_replicas: 0 }
  await request('/sail_orders', 'PUT', {
    settings,
    aliases: { sail_recent: { filter: { range: { order: { lte: 2 } } } } },
    mappings: {
      properties: {
        customer: { type: 'keyword' },
        note: { type: 'text' },
        order: { type: 'long' },
        amount: { type: 'long' },
        shipping: { properties: { city: { type: 'keyword' } } },
        created: { type: 'date' },
      },
    },
  })
  const lines = []
  for (let i = 1; i <= 207; i++) {
    lines.push(
      JSON.stringify({ create: { _id: 'order-' + i } }),
      JSON.stringify({
        customer: 'Sail ' + i,
        note: i % 2 ? 'hello world' : 'test',
        order: i,
        amount: JSON.rawJSON(String(9007199254740992n + BigInt(i))),
        shipping: { city: i % 2 ? '上海' : '深圳' },
        created: '2026-02-03T12:00:00Z',
      }),
    )
  }
  await request('/sail_orders/_bulk?refresh=true', 'POST', lines.join('\n') + '\n')
  await request('/_index_template/sail_test_events?create=true', 'PUT', {
    index_patterns: ['sail_events*'],
    data_stream: {},
    template: {
      settings,
      mappings: {
        properties: { '@timestamp': { type: 'date' }, level: { type: 'keyword' }, message: { type: 'text' } },
      },
    },
  })
  await request('/_data_stream/sail_events', 'PUT')
  await request('/sail_events/_doc?refresh=true', 'POST', {
    '@timestamp': new Date().toISOString(),
    level: 'info',
    message: 'sailing',
  })
}
async function seedGraph() {
  const driver = neo4j.driver('bolt://' + host + ':' + port, neo4j.auth.basic(user, password), {
    telemetryDisabled: true,
    connectionTimeout: 5000,
  })
  const session = driver.session({ database: 'neo4j' })
  try {
    const tx = await session.beginTransaction({ timeout: 10000 })
    try {
      const result = await tx.run('MATCH (n) RETURN n LIMIT 1')
      assert.ok(!result.records.length, '仅允许空的本机 neo4j 数据库')
      await tx.run(
        "UNWIND range(1,64) AS i CREATE (a:User {name:'Sail '+toString(i),uid:9007199254740992+i}) -[:VISITS {visits:i}]-> (b:City {name:'城市'+toString(i%5)})",
      )
      await tx.commit()
    } finally {
      if (tx.isOpen()) await tx.rollback()
    }
  } finally {
    await session.close()
    await driver.close()
  }
}
async function seedMetrics() {
  const client = new pg.Client({
    host,
    port,
    user,
    password: async () => password,
    database: 'qdb',
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
  })
  await client.connect()
  try {
    const build = await client.query('SELECT build() AS version')
    assert.match(build.rows[0].version, /QuestDB/i)
    const data = await client.query('SELECT table_name FROM tables() LIMIT 1')
    assert.ok(!data.rows.length, '仅允许空的本机 QuestDB 实例')
    await client.query(
      'CREATE TABLE sail_metrics (tag SYMBOL INDEX, amount DOUBLE, qty LONG, note VARCHAR, ts TIMESTAMP) TIMESTAMP(ts) PARTITION BY DAY WAL',
    )
    await client.query(
      "INSERT INTO sail_metrics SELECT rnd_symbol('上海','深圳','南京'), x*1.23, 9007199254740992L+x, 'DBSail-' || cast(x as string), timestamp_sequence('2026-01-02T07:08:09.000001Z', 100001) FROM long_sequence(351)",
    )
  } finally {
    await client.end()
  }
}
if (engine === 'elasticsearch' || engine === 'opensearch') await seedSearch()
else if (engine === 'questdb' && user && password) await seedMetrics()
else if (engine === 'neo4j' && user && password) await seedGraph()
else throw new Error('请选择 elasticsearch、opensearch、neo4j 或 questdb，后两者需填写临时账号与密码。')
console.log(engine + ' 本机测试数据已生成。')
