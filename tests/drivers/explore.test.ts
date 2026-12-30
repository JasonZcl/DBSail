import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { blankProfile, DEMO_ID, isSearch, canSwitchDatabase } from '../../src/shared/model'
import { indexQuery, indexName, readMappings } from '../../src/server/drivers/explore/searchQuery'
import { readCypher, graphParameters, GraphValues } from '../../src/server/drivers/explore/cypher'
import { bindStatement, isRead, pageSql, splitSql, isNumeric, asCell } from '../../src/shared/sql/statements'
import { copyColumns } from '../../src/shared/data/copy'
import { col, obj } from '../../src/server/drivers/base'
import { explainPlan } from '../../src/shared/sql/plan'
import { workspace } from '../fixtures/liveWorkspace'
import { explorers } from '../fixtures/instances'
import type { SearchSelection } from '../../src/shared/explore/types'

test('QuestDB integer types work in numeric aggregations without treating Oracle LONG as numeric', () => {
  assert.equal(isNumeric('LONG', 'oracle'), false)
  const types = ['LONG', 'BYTE', 'SHORT', 'DATE', 'TIMESTAMP_NS'].map((name) => col(name, name))
  assert.deepEqual(
    copyColumns('postgres', types, 'questdb').map((c) => c.type),
    ['BIGINT', 'BIGINT', 'BIGINT', 'TEXT', 'TEXT'],
  )
  for (const type of ['BYTE', 'SHORT', 'LONG']) {
    assert.ok(isNumeric(type, 'questdb'))
    assert.throws(() => asCell(col('qty', type), '0.3', 'questdb'), /整数/)
  }
})
const search: SearchSelection = { index: 'sail_orders', mode: 'text', fields: [], query: '' }
test('Search DSL accepts bounded field clauses, preserves 64-bit tokens and rejects remote requests or scripts', () => {
  const dsl = (query: string) => indexQuery({ ...search, mode: 'dsl', query })
  assert.deepEqual(indexQuery({ ...search, query: 'new order' }), {
    simple_query_string: { query: 'new order', default_operator: 'and' },
  })
  assert.deepEqual(indexQuery(search), { match_all: {} })
  assert.equal(indexName('logs-*', true), 'logs-*')
  for (const invalid of ['*', '_all', '.hidden', '-name', 'a/b', 'x,y', 'logs?x', 'other:logs', '%2f'])
    assert.throws(() => indexName(invalid))
  const filter =
    '{"bool":{"must":[{"match":{"message":"DBSail"}},{"range":{"seq":{"gte":9007199254740993}}}],"filter":{"exists":{"field":"user"}}}}'
  assert.equal(JSON.stringify(dsl('{"query":' + filter + '}')), filter)
  for (const invalid of [
    '[]',
    '{"script":{}}',
    '{"terms":{"x":{"index":"other","path":"x"}}}',
    '{"query":{"match_all":{}},"size":9000}',
    '{"bool":{"filter":{"script":{}}}}',
    '{"nested":{"path":"x","query":{"script":{}}}}',
    '{"range":{"n":{"unexpected":1}}}',
  ])
    assert.throws(() => dsl(invalid))
  const schema = readMappings({
    a: {
      mappings: {
        properties: {
          doc: { properties: { tag: { type: 'text', fields: { keyword: { type: 'keyword' } } } } },
        },
      },
    },
  })
  assert.deepEqual(
    schema.fields.map((f) => f.name),
    ['doc', 'doc.tag', 'doc.tag.keyword'],
  )
})
test('Cypher query gate, exact JSON parameters and integer mapping', () => {
  const read = "MATCH (n:`Set`) WHERE n.name='CREATE; SET' /* readonly */ RETURN n;"
  assert.equal(readCypher(read), read.slice(0, -1))
  assert.doesNotThrow(() => readCypher('WITH $items AS x UNWIND x AS i RETURN i'))
  for (const raw of [
    'CREATE (a)',
    'CALL db.labels()',
    'MATCH (a) DELETE a',
    'MATCH (a) SET a.name=1',
    'USE neo4j MATCH (n) RETURN n',
    'MATCH (a) RETURN a; RETURN 1',
    'RETURN 1 UNION CALL db.labels()',
    'LOAD CSV FROM $url AS l RETURN l',
    'RETURN "open',
  ])
    assert.throws(() => readCypher(raw))
  const params = graphParameters('{"i":9007199254740993,"n":42,"items":[1.25,false]}')
  const values = new GraphValues()
  assert.equal(values.cell(params.i), '9007199254740993')
  assert.equal(values.cell(params.n), 42)
  assert.equal(values.cell(params.items), '[1.25,false]')
  for (const bad of ['[]', 'null', '9223372036854775807', '{"bad":9223372036854775808}', '{"__proto__":1}'])
    assert.throws(() => graphParameters(bad))
})
test('QuestDB uses repeated PGWire markers, literal substring search, two-bound LIMIT and indented plans', () => {
  const p = blankProfile('questdb')
  assert.equal(p.port, 8812)
  assert.equal(p.readOnly, true)
  assert.equal(canSwitchDatabase(p.engine), false)
  const statement = splitSql('SELECT :x AS a,:x AS b;', 'questdb')[0]
  assert.equal(bindStatement('questdb', statement, [{ name: 'x', value: 'A' }]).sql, 'SELECT $1 AS a,$1 AS b')
  for (const sql of [
    'INSERT INTO t VALUES(1)',
    'COPY t FROM x',
    'CANCEL QUERY 11',
    'EXPLAIN UPDATE t SET x=1',
  ])
    assert.equal(isRead(splitSql(sql, 'questdb')[0]), false)
  const t = obj('sensors', 'table')
  t.columns = [col('name', 'SYMBOL'), col('ts', 'TIMESTAMP')]
  const q = pageSql('questdb', t, { table: t.name, offset: 10, size: 5, filters: [], search: 'A_1%' })
  assert.match(q.sql, /strpos\(lower\(cast\("name" as string\)\)/)
  assert.match(q.sql, /LIMIT 10, 15$/)
  assert.deepEqual(q.params, ['A_1%', 'A_1%'])
  const plan = explainPlan('questdb', {
    rows: [['PageFrame'], ['    Row forward scan'], ['    Frame forward scan on: t']],
    fields: [],
    affected: 0,
    more: false,
  })
  assert.equal(plan.steps[2].parent, '0')
})
test('Search worker scopes indices and scrolls to one connection and releases server resources after export', async (t) => {
  const released: string[] = []
  let created = 0
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const input = body ? JSON.parse(body) : {}
    const path = req.url?.split('?')[0]
    res.setHeader('Content-Type', 'application/json')
    const send = (data: unknown) => res.end(JSON.stringify(data))
    if (path === '/') return send({ version: { number: '8.19.4' } })
    if (path === '/_resolve/index/sail*')
      return send({
        indices: [
          { name: 'sail_orders' },
          { name: 'sail_private', attributes: ['hidden'] },
          { name: '.system' },
        ],
      })
    if (path === '/sail_orders/_mapping')
      return send({ sail_orders: { mappings: { properties: { name: { type: 'keyword' } } } } })
    if (path === '/_search/scroll' && req.method === 'DELETE') {
      released.push(input.scroll_id[0])
      return send({ succeeded: true })
    }
    if (path === '/sail_orders/_search' || path === '/_search/scroll') {
      const id = input.scroll_id || 'private-' + ++created
      return send({
        _scroll_id: id,
        took: 3,
        hits: {
          total: { value: 2, relation: 'eq' },
          hits: [
            {
              _index: 'sail_orders',
              _id: input.scroll_id ? 'second' : 'first',
              _source: { n: JSON.rawJSON('9007199254740993') },
            },
          ],
        },
      })
    }
    res.statusCode = 404
    send({})
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const address = server.address()
  assert(address && typeof address === 'object')
  const { run, svc, close } = workspace()
  t.after(async () => {
    await close()
    server.closeAllConnections()
    server.close()
  })
  const { id, readOnly } = await run('save', {
    profile: {
      ...blankProfile('elasticsearch'),
      port: address.port,
      tls: false,
      readOnly: false,
      database: 'sail*',
    },
  })
  assert.equal(readOnly, true)
  assert.deepEqual((await run('connect', { id })).indices, ['sail_orders'])
  await assert.rejects(run('indexSchema', { id, index: 'sail_private' }), /范围/)
  assert.equal((await run('indexSchema', { id, index: search.index })).fields[0].type, 'keyword')
  const args = { id, ...search, size: 1 }
  const page = await run('indexSearch', args)
  assert.ok(page.cursor && !page.cursor.includes('private-'))
  await assert.rejects(run('indexSearch', { ...args, cursor: randomUUID() }), /过期/)
  await assert.rejects(run('indexSearch', { ...args, query: 'other', cursor: page.cursor }), /过期/)
  const final = await run('indexSearch', { ...args, cursor: page.cursor })
  assert(!final.cursor)
  assert.equal(final.offset, 1)
  await assert.rejects(run('indexSearch', { ...args, cursor: page.cursor }), /过期/)
  await assert.rejects(run('indexExport', { id, ...search, name: 'test', expected: 1 }), /文档数量/)
  const file = await run('indexExport', { id, ...search, name: 'test', expected: 2 })
  assert.ok(file?.token)
  const local = svc.takeDownload(file.token)
  assert.ok(local)
  try {
    const data = readFileSync(local.path, 'utf8')
    assert.equal(JSON.parse(data).length, 2)
    assert.ok(data.includes('9007199254740993'))
  } finally {
    await local.dispose()
  }
  assert.deepEqual(released, ['private-1', 'private-2', 'private-3'])
  await assert.rejects(run('execute', { id, sql: 'SELECT 1', maxRows: 5 }), /不支持 SQL/)
  await run('connect', { id: DEMO_ID })
  await assert.rejects(run('indexSearch', { ...args, id: DEMO_ID }), /Elasticsearch/)
  await assert.rejects(
    run('graphQuery', { id: DEMO_ID, cypher: 'RETURN 1', parameters: '{}', limit: 10 }),
    /Neo4j/,
  )
})
for (const config of explorers)
  test(config.profile.engine + ' · live read-only workspace, metadata and sampled reads', async (t) => {
    const { run, close } = workspace()
    t.after(close)
    const { id, engine, host, readOnly } = await run('save', config)
    const c = await run('connect', { id })
    assert.ok(readOnly && c.version)
    await assert.rejects(run('transaction', { id, action: 'begin' }), /只读/)
    const seeded = process.env.DBSAIL_EXPLORE_FIXTURES === '1' && host === '127.0.0.1'
    if (isSearch(engine)) {
      assert.ok(c.indices)
      if (!seeded) return
      assert.equal(c.indexKinds?.sail_recent, 'alias')
      assert.equal(c.indexKinds?.sail_events, 'stream')
      for (const [index, expected] of [
        ['sail_recent', 2],
        ['sail_events', 1],
      ] as const) {
        const filtered = await run('indexSearch', { id, ...search, index, size: 25 })
        assert.equal(filtered.total, expected)
        assert.ok(filtered.documents[0].index !== index)
      }
      const page = await run('indexSearch', { id, ...search, size: 25, query: 'hello' })
      assert.equal(page.total, 104)
      assert.ok(page.cursor)
      const next = await run('indexSearch', { id, ...search, size: 25, query: 'hello', cursor: page.cursor })
      assert.equal(next.offset, 25)
      const other = await run('save', {
        ...config,
        profile: { ...config.profile, name: engine + ' alias', id: '', database: 'sail_recent' },
      })
      const only = await run('connect', { id: other.id })
      assert.deepEqual(only.indices, ['sail_recent'])
      await assert.rejects(run('indexSearch', { id: other.id, ...search, size: 25 }), /范围|scope/i)
      assert.equal(
        (await run('indexSearch', { id: other.id, ...search, index: 'sail_recent', size: 25 })).total,
        2,
      )
      assert.equal((await run('indexSearch', { id, ...search, size: 25 })).total, 207)
    } else if (engine === 'neo4j') {
      assert.ok(c.graph)
      const args = { id, cypher: 'RETURN $n', parameters: '{"n":9007199254740993}', limit: 5 }
      assert.equal((await run('graphQuery', args)).grid.rows[0][0], '9007199254740993')
      if (!seeded) return
      const result = await run('graphQuery', {
        ...args,
        cypher: 'MATCH p=(a:User)-[:VISITS]->(b:City) RETURN p',
      })
      assert.equal(result.grid.rows.length, 5)
      assert.ok(result.grid.more)
      assert.equal(result.edges.length, 5)
      assert.equal(result.nodes.length, 10)
    } else {
      const reply = await run('execute', { id, sql: 'SELECT 20 + 22 AS answer;', maxRows: 1 })
      assert.equal(Number(reply.results[0].rows[0][0]), 42)
      if (!seeded) return
      const page = await run('browse', {
        id,
        table: 'sail_metrics',
        offset: 0,
        size: 5,
        search: 'DBSail',
        filters: [],
      })
      assert.equal(page.count, 351)
      assert.equal(page.rows[0][2], '9007199254740993')
      assert.equal(page.rows[0][4], '2026-01-02 07:08:09.000001')
      for (const [column, op, value, count] of [
        ['qty', 'gt', '9007199254740993', 350],
        ['qty', 'eq', '9007199254740993', 1],
        ['ts', 'gt', '2026-01-02 07:08:09.000001', 350],
        ['note', 'starts', 'DBSail-35', 3],
      ] as const) {
        const result = await run('browse', {
          id,
          table: 'sail_metrics',
          offset: 0,
          size: 5,
          search: '',
          filters: [{ column, op, value }],
        })
        assert.equal(result.count, count)
      }
      const matches = await run('findValue', { id, table: 'sail_metrics', text: 'DBSail' })
      assert.ok(matches.more)
      assert.equal(matches.rows.length, 10)
      const metrics = c.tables.find((t) => t.name === 'sail_metrics')!
      const create = copyColumns('sqlite', metrics.columns, engine)
      await run('connect', { id: DEMO_ID })
      const copied = await run('transfer', {
        source: id,
        table: 'sail_metrics',
        target: DEMO_ID,
        destination: 'metrics_copy',
        create,
        limit: 1000,
        expected: 351,
        mapping: create.map((c) => ({ from: c.name, to: c.name })),
      })
      assert.equal(copied, 351)
      const exact = await run('execute', {
        id: DEMO_ID,
        sql: 'SELECT qty,ts FROM metrics_copy ORDER BY ts LIMIT 1',
        maxRows: 1,
      })
      assert.deepEqual(exact.results[0].rows, [['9007199254740993', '2026-01-02 07:08:09.000001']])
    }
  })

// Only explicitly supplied disposable databases may participate in the SSH check.
for (const { profile, password } of explorers) {
  if (profile.host !== '127.0.0.1' || profile.engine === 'neo4j') continue
  test(profile.engine + ' · direct driver can read metadata and data through an SSH tunnel', async (t) => {
    const { localJump } = await import('../fixtures/sshLab')
    const { Session } = await import('../../src/server/session')
    const jump = await localJump([profile.port])
    const session = new Session({ ...profile, ssh: jump.profile }, password, jump.password)
    t.after(async () => {
      try {
        await session.close()
      } finally {
        jump.close()
      }
    })
    const c = await session.connect()
    assert.ok(c.version)
    if (profile.engine === 'questdb') {
      assert.equal((await session.db.query('SELECT 42')).rows[0][0], 42)
      assert.ok(jump.forwards >= 1)
    } else {
      assert.ok(c.indices)
      if (process.env.DBSAIL_EXPLORE_FIXTURES === '1' && c.indices.includes(search.index)) {
        const { SearchDriver } = await import('../../src/server/drivers/explore/search')
        const engine = session.db as InstanceType<typeof SearchDriver>
        const page = await engine.search({ id: profile.id, ...search, size: 1 })
        assert.equal(page.total, 207)
        assert.ok(jump.forwards >= 3)
      }
    }
    assert.equal(jump.authentications, 1)
  })
}
