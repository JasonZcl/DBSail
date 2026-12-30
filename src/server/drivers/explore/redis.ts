import { tr } from '../../../shared/i18n'
import { isUtf8 } from 'node:buffer'
import { isIP } from 'node:net'
import type { RedisClientType } from '@redis/client'
import type { Params } from '../../../shared/model'
import type { RedisPart, RedisKey, RedisDetail, RedisScan } from '../../../shared/explore/redis'
import { InspectorDriver } from '../base'

const keyLimit = 32768
const stringChunk = 65536
const pageSize = 40

function part(input: Buffer | string, limit = 16384): RedisPart {
  const raw = typeof input === 'string' ? Buffer.from(input) : input
  let bytes = raw.subarray(0, limit)
  if (raw.length > limit) bytes = completePrefix(bytes)
  const binary = !isUtf8(bytes) || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(bytes.toString('utf8'))
  return {
    text: bytes.toString(binary ? 'base64' : 'utf8'),
    bytes: raw.length,
    binary,
    truncated: bytes.length < raw.length,
  }
}
// Leave a split UTF-8 character for the next byte range. Truly binary
// chunks remain available in base64 instead of losing bytes to replacement.
function completePrefix(b: Buffer) {
  if (isUtf8(b)) return b
  for (let end = b.length - 1; end > 0 && end >= b.length - 3; end--) {
    if (b[end] < 0xc2 || b[end] > 0xf4) continue
    const width = b[end] < 0xe0 ? 2 : b[end] < 0xf0 ? 3 : 4
    if (end + width > b.length && isUtf8(b.subarray(0, end))) return b.subarray(0, end)
  }
  return b
}
function keyInfo(raw: Buffer, type: string, ttl: number): RedisKey {
  return {
    token: raw.length <= keyLimit ? raw.toString('base64url') : undefined,
    name: part(raw, 1024),
    type,
    ttl,
  }
}
const denied = (e: unknown) => e instanceof Error && /^NOPERM\b/.test(e.message)

export class RedisDriver extends InspectorDriver {
  private client?: RedisClientType<{}, {}, {}, 2>
  private blob = 0
  private version = 'Redis'
  private showTotal = true
  get disconnected() {
    return !!this.client && !this.client.isReady
  }
  async open() {
    if (this.tunnel) throw new Error(tr('Redis 当前仅支持直连。'))
    const { createClient, RESP_TYPES } = await import('@redis/client')
    this.blob = RESP_TYPES.BLOB_STRING
    const { host, port, user, ca, database, tls } = this.profile
    const base = { host, port, connectTimeout: 10000, reconnectStrategy: false as const }
    // A single endpoint only. Do not discover nodes or follow redirections.
    const client = (this.client = createClient({
      RESP: 2,
      username: user === 'default' ? undefined : user,
      password: this.password || undefined,
      database: Number(database),
      disableOfflineQueue: true,
      disableClientInfo: true,
      socket: tls
        ? {
            ...base,
            tls: true,
            servername: isIP(host) ? undefined : host,
            rejectUnauthorized: true,
            ca: ca || undefined,
          }
        : base,
    }))
    client.on('error', () => {})
    await client.connect()
    await this.command(['PING'])
    try {
      const hello = await this.command<(Buffer | number)[]>(['HELLO', '2'])
      const index = hello.findIndex((v) => String(v) === 'version')
      if (index >= 0 && /^[0-9.-]+$/.test(String(hello[index + 1]))) this.version += ' ' + hello[index + 1]
      const mode = hello.findIndex((v) => String(v) === 'mode')
      if (mode >= 0 && String(hello[mode + 1]) !== 'standalone')
        throw new Error(tr('请选择 Redis 单机实例或提供单机协议的代理。'))
    } catch (err) {
      if (!denied(err) && !(err instanceof Error && /unknown command.*HELLO/i.test(err.message))) throw err
    }
    await this.command(['SCAN', '0', 'COUNT', '1'])
  }
  async close() {
    if (this.client?.isOpen) this.client.destroy()
  }
  async directory() {
    // INFO keyspace only reports nonempty logical DBs. Never call CONFIG
    // or change SELECT on the worker currently reading a key.
    const databases = new Set([this.profile.database])
    try {
      const info = await this.command<Buffer>(['INFO', 'keyspace'])
      for (const line of String(info).split(/\r?\n/)) {
        const name = line.match(/^db(\d+):keys=/)?.[1]
        if (name && databases.size < 2048) databases.add(name)
      }
    } catch (error) {
      if (!denied(error) && !/unknown command.*INFO/i.test(String(error))) throw error
    }
    return { databases: [...databases], schemaStats: [], limited: true }
  }
  async probe() {
    return { version: this.version, databases: (await this.directory()).databases, schemas: [] }
  }
  async catalog() {
    await this.command(['PING'])
    return { version: this.version, database: this.profile.database, schema: '', tables: [] }
  }

  // The API has no route for a raw command. All command names and options
  // below are constants, and binary key bytes are always individual arguments.
  private async command<T>(args: (string | Buffer)[]) {
    if (!this.client?.isReady) throw new Error(tr('Redis 连接已断开，请重新连接。'))
    try {
      return await this.client.sendCommand<T>(args, { typeMapping: { [this.blob]: Buffer } })
    } catch (e) {
      if (e instanceof Error && /^WRONGTYPE\b/.test(e.message))
        throw new Error(tr('键的类型已变化，请刷新后重试。'))
      throw e
    }
  }
  private async inspect(raw: Buffer) {
    const [type, ttl] = await Promise.all([
      this.command<string>(['TYPE', raw]),
      this.command<number>(['PTTL', raw]),
    ])
    return keyInfo(raw, String(type), ttl)
  }
  async scan({ pattern, cursor, type }: Params<'redisScan'>): Promise<RedisScan> {
    const page: RedisScan = { keys: [] }
    if (this.showTotal)
      try {
        page.total = await this.command<number>(['DBSIZE'])
      } catch (e) {
        if (!denied(e)) throw e
        this.showTotal = false
      }
    const seen = new Set<string>()
    // COUNT is a hint. Redis can return an empty page with a nonzero
    // cursor. Cap work on sparse matches and let the user continue.
    for (let round = 0; round < 6; round++) {
      const args = ['SCAN', cursor, 'MATCH', pattern || '*', 'COUNT', '80']
      if (type) args.push('TYPE', type)
      const [next, keys] = await this.command<[Buffer, Buffer[]]>(args)
      cursor = String(next)
      if (keys.length > 512 || keys.reduce((sum, k) => sum + k.length, 0) > 2 * 1024 * 1024)
        throw new Error(tr('单次返回的键名过多或过大，请缩小匹配范围。'))
      const rows = await Promise.all(keys.map((raw) => this.inspect(raw)))
      for (const key of rows) {
        if (key.ttl === -2 || key.type === 'none' || (type && key.type !== type)) continue
        if (key.token !== undefined) {
          if (seen.has(key.token)) continue
          seen.add(key.token)
        }
        page.keys.push(key)
      }
      if (cursor === '0' || page.keys.length) break
    }
    if (cursor !== '0') page.next = cursor
    return page
  }
  async read({ token, cursor }: Params<'redisRead'>): Promise<RedisDetail> {
    const raw = Buffer.from(token, 'base64url')
    if (raw.length > keyLimit || raw.toString('base64url') !== token) throw new Error(tr('无效的 Redis 键'))
    const key = await this.inspect(raw)
    const result: RedisDetail = { key, labels: [], rows: [] }
    if (key.ttl === -2 || key.type === 'none')
      return { ...result, notice: tr('该键已过期或被删除，请刷新列表。') }
    const stream = key.type === 'stream'
    if (cursor !== '0' && stream !== cursor.includes('-')) throw new Error(tr('键的类型已变化，请重新打开。'))
    const offset = Number(cursor)
    if (
      ['string', 'list', 'zset'].includes(key.type) &&
      (!Number.isSafeInteger(offset) || offset > Number.MAX_SAFE_INTEGER - stringChunk)
    )
      throw new Error(tr('无效的读取位置'))
    let used = 0
    const row = (...items: (Buffer | string)[]) => {
      const parts = items.map((item) => part(item))
      used += parts.reduce((n, p) => n + p.text.length + 32, 0)
      if (used > 2 * 1024 * 1024 || result.rows.length >= 5000)
        throw new Error(tr('集合单页内容过大，无法安全显示。'))
      result.rows.push(parts)
    }
    if (key.type === 'string') {
      const [size, chunk] = await Promise.all([
        this.command<number>(['STRLEN', raw]),
        this.command<Buffer>(['GETRANGE', raw, cursor, String(offset + stringChunk - 1)]),
      ])
      result.size = size
      result.unit = tr('字节')
      result.labels = [tr('值')]
      const page = offset + chunk.length < size ? completePrefix(chunk) : chunk
      result.rows = [[part(page, stringChunk)]]
      if (page.length && offset + page.length < size) result.next = String(offset + page.length)
    } else if (key.type === 'list' || key.type === 'zset') {
      const list = key.type === 'list'
      const [size, values] = await Promise.all([
        this.command<number>([list ? 'LLEN' : 'ZCARD', raw]),
        this.command<Buffer[]>([
          list ? 'LRANGE' : 'ZRANGE',
          raw,
          cursor,
          String(offset + pageSize - 1),
          ...(list ? [] : ['WITHSCORES']),
        ]),
      ])
      result.size = size
      result.unit = tr('项')
      result.labels = list ? [tr('下标'), tr('值')] : [tr('分数'), tr('成员')]
      if (list) values.forEach((value, i) => row(String(offset + i), value))
      else for (let i = 0; i < values.length; i += 2) row(values[i + 1], values[i])
      if (result.rows.length && offset + result.rows.length < size)
        result.next = String(offset + result.rows.length)
    } else if (key.type === 'set' || key.type === 'hash') {
      const hash = key.type === 'hash'
      const [size, [next, values]] = await Promise.all([
        this.command<number>([hash ? 'HLEN' : 'SCARD', raw]),
        this.command<[Buffer, Buffer[]]>([hash ? 'HSCAN' : 'SSCAN', raw, cursor, 'COUNT', String(pageSize)]),
      ])
      result.size = size
      result.unit = hash ? tr('个字段') : tr('项')
      result.labels = hash ? [tr('字段'), tr('值')] : [tr('成员')]
      if (hash) for (let i = 0; i < values.length; i += 2) row(values[i], values[i + 1])
      else for (const value of values) row(value)
      if (String(next) !== '0') result.next = String(next)
    } else if (stream) {
      const [size, list] = await Promise.all([
        this.command<number>(['XLEN', raw]),
        this.command<[Buffer, Buffer[]][]>([
          'XREVRANGE',
          raw,
          cursor === '0' ? '+' : cursor,
          '-',
          'COUNT',
          String(pageSize + 1),
        ]),
      ])
      result.size = size
      result.unit = tr('条消息')
      result.labels = [tr('消息 ID'), tr('字段'), tr('值')]
      for (const [id, fields] of list.slice(0, pageSize))
        for (let i = 0; i < fields.length; i += 2) row(id, fields[i], fields[i + 1])
      if (list.length > pageSize) result.next = String(list[pageSize][0])
    } else result.notice = tr('当前键类型只显示基本信息。')
    key.ttl = await this.command<number>(['PTTL', raw])
    if (key.ttl === -2) return { key, labels: [], rows: [], notice: tr('该键已过期或被删除，请刷新列表。') }
    return result
  }
}
