import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { blankProfile, DEMO_ID } from '../../src/shared/model'
import { redisDuration, validRedisDatabase, type RedisType } from '../../src/shared/explore/redis'
import { workspace } from '../fixtures/liveWorkspace'
import { redis } from '../fixtures/instances'

test('Redis connection parameters, read-only policy and typed requests are enforced outside the UI', async (t) => {
  const { run, svc, close } = workspace()
  t.after(close)
  const initial = blankProfile('redis')
  assert.deepEqual(
    [initial.port, initial.user, initial.database, initial.readOnly],
    [6379, 'default', '0', true],
  )
  for (const value of ['-1', '1.2', '01', '1e3', '2147483648', '0/1', '2\r\nQUIT'])
    assert.equal(validRedisDatabase(value), false)
  assert.deepEqual([-2, -1, 85, 7000, 62000].map(redisDuration), [
    '已失效',
    '永久',
    '不足 1 秒',
    '7 秒',
    '1 分 2 秒',
  ])
  const profile = { ...initial, user: '', database: '', readOnly: false }
  const saved = await run('save', { profile })
  assert.equal(saved.readOnly, true)
  assert.equal(saved.user, 'default')
  assert.equal(saved.database, '0')
  await assert.rejects(run('save', { profile: { ...initial, database: 'invalid' } }), /数据库编号/)
  await assert.rejects(
    run('save', {
      profile: {
        ...initial,
        ssh: { host: 'localhost', port: 22, user: 'test', auth: 'agent', fingerprint: 'test' },
      },
    }),
    /直连/,
  )
  const id = DEMO_ID
  await run('connect', { id })
  await assert.rejects(run('redisScan', { id, pattern: '*', cursor: '0' }), /Redis/)
  for (const args of [{ cursor: '-1' }, { type: 'string x' }, { cmd: 'SET' }, { cursor: '0-1' }]) {
    const packet = await svc.request('redisScan', { id, pattern: '*', cursor: '0', ...args })
    assert.match(packet.error ?? '', /参数无效/)
  }
  assert.match(
    (await svc.request('redisRead', { id, token: 'invalid token', cursor: '0' })).error ?? '',
    /参数无效/,
  )
})

// A small RESP2 fixture keeps the worker path testable without a Redis server.
// Parse only the bulk string arrays sent by node-redis, including binary names.
function request(data: Buffer) {
  const end = data.indexOf('\r\n')
  if (end < 0) return
  const words: Buffer[] = []
  const count = Number(data.toString('ascii', 1, end))
  let start = end + 2
  for (let i = 0; i < count; i++) {
    const split = data.indexOf('\r\n', start)
    if (split < 0) return
    const length = Number(data.toString('ascii', start + 1, split))
    start = split + 2
    if (data.length < start + length + 2) return
    words.push(data.subarray(start, start + length))
    start += length + 2
  }
  return { words, rest: data.subarray(start) }
}
test('Redis worker follows empty SCAN pages, preserves binary keys and never treats a pattern as a command', async (t) => {
  const { run, close } = workspace()
  const key = Buffer.from([0xff, 0, 13, 10, 0x31])
  const seen: string[] = []
  const pattern = 'user:*\r\nPING'
  const server = createServer((socket) => {
    let data: Buffer = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk])
      while (data.length) {
        const parsed = request(data)
        if (!parsed) return
        const [word, ...args] = parsed.words
        data = parsed.rest
        const cmd = String(word)
        seen.push(cmd)
        if (cmd === 'PING') socket.write('+PONG\r\n')
        else if (cmd === 'HELLO') socket.write('*2\r\n$7\r\nversion\r\n$5\r\n7.2.0\r\n')
        else if (cmd === 'INFO') {
          assert.deepEqual(args.map(String), ['keyspace'])
          socket.write('-NOPERM not permitted\r\n')
        } else if (cmd === 'DBSIZE') socket.write('-NOPERM not permitted\r\n')
        else if (cmd === 'SCAN') {
          if (String(args[1]) === 'MATCH') assert.equal(String(args[2]), pattern)
          if (String(args[0]) === '0') socket.write('*2\r\n$2\r\n17\r\n*0\r\n')
          else
            socket.write(
              Buffer.concat([Buffer.from('*2\r\n$1\r\n0\r\n*1\r\n$5\r\n'), key, Buffer.from('\r\n')]),
            )
        } else {
          assert.deepEqual(args[0], key)
          if (cmd === 'TYPE') socket.write('+string\r\n')
          else if (cmd === 'PTTL') socket.write(':-1\r\n')
          else if (cmd === 'STRLEN') socket.write(':3\r\n')
          else if (cmd === 'GETRANGE')
            socket.write(
              Buffer.concat([Buffer.from('$3\r\n'), Buffer.from([255, 0, 1]), Buffer.from('\r\n')]),
            )
          else socket.write('-ERR unsupported\r\n')
        }
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await close()
    server.close()
  })
  const profile = { ...blankProfile('redis'), port: (server.address() as AddressInfo).port }
  const { id } = await run('save', { profile })
  const result = await run('connect', { id })
  assert.equal(result.version, 'Redis 7.2.0')
  assert.deepEqual(result.directory?.databases, ['0'])
  const page = await run('redisScan', { id, pattern, cursor: '0' })
  assert.equal(page.next, undefined)
  assert.equal(page.total, undefined)
  assert.equal(page.keys.length, 1)
  assert.equal(page.keys[0].name.binary, true)
  const token = page.keys[0].token!
  assert.equal(token, key.toString('base64url'))
  const detail = await run('redisRead', { id, token, cursor: '0' })
  assert.equal(detail.rows[0][0].binary, true)
  assert.deepEqual(Buffer.from(detail.rows[0][0].text, 'base64'), Buffer.from([255, 0, 1]))
  assert.equal(seen.filter((cmd) => cmd === 'SCAN').length, 3)
  const count = seen.length
  await assert.rejects(run('execute', { id, sql: 'SELECT 1', maxRows: 2, approved: true }), /不支持 SQL/)
  await assert.rejects(run('transaction', { id, action: 'begin' }), /只读/)
  await assert.rejects(run('import', { id, table: 'test', columns: ['k'], rows: [['1']] }), /只读/)
  await assert.rejects(run('redisRead', { id, token: 'A', cursor: '0' }), /无效/)
  assert.equal(seen.length, count)
})

for (const input of redis)
  test('Redis · live ACL login, key scanning and read-only type inspection', async (t) => {
    const { run, close } = workspace()
    t.after(close)
    const { id, readOnly } = await run('save', input)
    assert.ok(readOnly)
    assert.match((await run('test', input)).version, /^Redis/)
    await run('connect', { id })
    const scan = (pattern: string, cursor = '0', type?: RedisType) =>
      run('redisScan', { id, pattern, type, cursor })
    const first = await scan('*')
    assert.ok(Array.isArray(first.keys))
    if (process.env.DBSAIL_REDIS_FIXTURES !== '1' || input.profile.host !== '127.0.0.1') return
    const all = new Map(first.keys.map((k) => [k.token, k]))
    const visited = new Set<string>()
    for (let cursor = first.next; cursor;) {
      assert.ok(!visited.has(cursor) && visited.size < 1000, 'SCAN 游标没有收敛')
      visited.add(cursor)
      const next = await scan('*', cursor)
      for (const item of next.keys) all.set(item.token, item)
      cursor = next.next
    }
    assert.equal(all.size, first.total)
    const read = (key: string, cursor = '0', who = id) =>
      run('redisRead', { id: who, token: Buffer.from(key).toString('base64url'), cursor })
    const one = async (key: string) => (await read(key)).rows[0][0].text
    assert.equal(await one(''), 'blank key')
    assert.equal(await one('dbsail:empty'), '')
    assert.equal(await one('dbsail:问候'), '你好，库帆 🚢')
    assert.equal(await one('dbsail:escape\nSET a b'), 'literal')
    assert.equal((await read('dbsail:missing')).key.ttl, -2)
    const long = await read('dbsail:long')
    assert.equal(long.rows[0][0].text, 'x'.repeat(65535))
    assert.equal((await read('dbsail:long', long.next)).rows[0][0].text, '文末🚢')
    assert.equal((await scan('dbsail:*', '0', 'hash')).keys[0].name.text, 'dbsail:hash')
    for (const [key, type] of [
      ['hash', 'hash'],
      ['set', 'set'],
      ['list', 'list'],
      ['scores', 'zset'],
      ['stream', 'stream'],
    ]) {
      let cursor: string | undefined = '0'
      const values: string[][] = []
      const seen = new Set<string>()
      do {
        assert.ok(!seen.has(cursor) && seen.size < 1000, '分页游标没有收敛')
        seen.add(cursor)
        const data = await read('dbsail:' + key, cursor)
        assert.equal(data.key.type, type)
        assert.equal(data.size, 110)
        values.push(...data.rows.map((row) => row.map((v) => v.text)))
        cursor = data.next
      } while (cursor)
      if (type === 'stream') {
        assert.equal(values.length, 220)
        assert.deepEqual(
          values.filter((r) => r[1] === 'msg').map((r) => r[0]),
          Array.from({ length: 110 }, (_, i) => 110 - i + '-0'),
        )
      } else {
        assert.equal(new Set(values.map((row) => row[0])).size, 110)
        if (type === 'zset') assert.deepEqual(values.at(-1), ['55', '昵称 110'])
        if (type === 'list') assert.deepEqual(values.at(-1), ['109', '列表 110'])
      }
    }
    const target = await run('sibling', { id, name: 'DB 1', database: '1', schema: '', remember: false })
    await run('connect', { id: target.id })
    assert.equal((await read('dbsail:plain', '0', target.id)).rows[0][0].text, 'database one')
    assert.match(await one('dbsail:plain'), /000012/)
  })
