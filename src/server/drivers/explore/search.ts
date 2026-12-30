import { tr } from '../../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { connect as connectTls } from 'node:tls'
import { engineNames, MAX_BYTES, type Params } from '../../../shared/model'
import type { SearchPage, SearchSelection } from '../../../shared/explore/types'
import { InspectorDriver } from '../base'
import { indexName, indexQuery, parseExact, readMappings } from './searchQuery'

type Hit = { _id: string; _index: string; _score?: number; _source?: unknown }
type Response = {
  _scroll_id?: string
  _shards?: { failed: number }
  timed_out?: boolean
  took: number
  hits: { total: { relation: string; value: number }; hits: Hit[] }
}
type Scroll = {
  id?: string
  ticket?: string
  key: string
  offset: number
  total?: number
}
const lifetime = '90s'
const signature = (args: SearchSelection, size: number) =>
  JSON.stringify([args.index, args.mode, args.query, args.fields, args.sort?.field, args.sort?.desc, size])

export class SearchDriver extends InspectorDriver {
  private version = ''
  private indices = new Map<string, Set<string>>()
  private active?: AbortController
  private current?: Scroll

  private async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const p = this.profile
    const controller = new AbortController()
    const cleanup = method === 'DELETE'
    if (!cleanup) this.active = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(cleanup ? 2500 : 30000)])
    try {
      const data = body === undefined ? '' : JSON.stringify(body)
      const request = p.tls ? httpsRequest : httpRequest
      const tls = {
        rejectUnauthorized: true,
        ca: p.ca || undefined,
        servername: isIP(p.host) ? undefined : p.host,
      }
      const stream = await this.tunnel?.stream()
      if (signal.aborted) {
        stream?.destroy()
        signal.throwIfAborted()
      }
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const req = request(
          {
            hostname: p.host,
            port: p.port,
            method,
            path,
            signal,
            ...tls,
            auth: p.user ? p.user + ':' + this.password : undefined,
            headers: {
              Accept: 'application/json',
              'User-Agent': 'DBSail',
              ...(data
                ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
                : {}),
            },
            ...(stream
              ? {
                  createConnection: () =>
                    p.tls ? connectTls({ ...tls, host: p.host, socket: stream }) : stream,
                }
              : {}),
          },
          resolve,
        )
        req.once('error', reject)
        req.end(data || undefined)
      })
      const chunks: Buffer[] = []
      let bytes = 0
      for await (const chunk of response) {
        bytes += chunk.length
        if (bytes > MAX_BYTES) throw new Error(tr('单次响应超过 24 MB，请减少每页条数或选取更少字段。'))
        chunks.push(chunk)
      }
      const status = response.statusCode || 0
      if (status === 401 || status === 403)
        throw new Error(tr('没有访问权限，请检查用户名、密码和索引读取权限。'))
      if (status === 404 && path === '/_search/scroll') throw new Error(tr('翻页会话已过期，请重新检索。'))
      let raw
      try {
        raw = parseExact(Buffer.concat(chunks).toString('utf8'))
      } catch {
        throw new Error(tr('服务未返回有效的 JSON，请检查 HTTP 端口和 TLS 设置。'))
      }
      if (status < 200 || status >= 300) {
        const details = (raw as { error?: { reason?: string; root_cause?: { reason?: string }[] } })?.error
        const reason = details?.root_cause?.[0]?.reason || details?.reason
        throw new Error(
          engineNames[p.engine] +
            tr(' 请求失败（HTTP ') +
            status +
            tr('）') +
            (typeof reason === 'string' ? ' ' + reason.slice(0, 400) : ''),
        )
      }
      return raw as T
    } catch (err) {
      if (controller.signal.aborted) throw new Error(tr('操作已取消'))
      if (signal.aborted) throw new Error(tr('索引服务响应超时，请缩小检索范围。'))
      throw err
    } finally {
      if (this.active === controller) this.active = undefined
    }
  }
  async open() {
    if (this.password && !this.profile.user) throw new Error(tr('使用密码时请填写用户名。'))
    const info = await this.call<{ version?: { distribution?: string; number?: string } }>('GET', '/')
    const os = info?.version?.distribution === 'opensearch'
    if (!info?.version?.number || os !== (this.profile.engine === 'opensearch'))
      throw new Error(tr('服务类型与选择的搜索引擎不一致，请检查端口和数据库类型。'))
    this.version = engineNames[this.profile.engine] + ' ' + String(info.version.number).slice(0, 64)
  }
  private async resolve() {
    const name = indexName(this.profile.database || '*', true)
    const data = await this.call<{
      indices: { name: string; attributes?: string[] }[]
      aliases?: { name: string; indices: string[] }[]
      data_streams?: { name: string; backing_indices: string[] }[]
    }>('GET', '/_resolve/index/' + name + '?expand_wildcards=open')
    const targets = new Map<string, Set<string>>()
    const kinds = new Map<string, 'index' | 'alias' | 'stream'>()
    function add(key: string, kind: 'index' | 'alias' | 'stream', members: string[]) {
      try {
        indexName(key)
      } catch {
        return
      }
      if (!members?.length || members.some((s) => typeof s !== 'string')) return
      targets.set(key, new Set(members))
      kinds.set(key, kind)
    }
    for (const item of data.indices) {
      if (item.attributes?.some((a) => ['hidden', 'closed', 'system'].includes(a))) continue
      add(item.name, 'index', [item.name])
    }
    // Resolve backing names only for verifying returned hits. All queries go
    // to the selected alias or data stream so server filters remain effective.
    for (const alias of data.aliases ?? []) add(alias.name, 'alias', alias.indices)
    for (const stream of data.data_streams ?? []) add(stream.name, 'stream', stream.backing_indices)
    this.indices = targets
    return { indices: [...targets.keys()].sort(), indexKinds: Object.fromEntries(kinds) }
  }
  async probe() {
    return { version: this.version, databases: (await this.resolve()).indices, schemas: [] }
  }
  async catalog() {
    return {
      version: this.version,
      database: this.profile.database,
      schema: '',
      tables: [],
      ...(await this.resolve()),
    }
  }
  private check(index: string) {
    if (!this.indices.has(index)) throw new Error(tr('此索引不在当前连接范围内，请刷新索引列表。'))
    return indexName(index)
  }
  async mapping(index: string) {
    return readMappings(await this.call('GET', '/' + this.check(index) + '/_mapping'))
  }
  async cancel() {
    this.active?.abort()
  }
  async close() {
    await this.cancel()
    await this.release(this.current)
  }
  private async release(scroll?: Scroll) {
    if (!scroll) return
    if (scroll === this.current) this.current = undefined
    if (scroll.id) {
      const id = scroll.id
      scroll.id = undefined
      // A timed-out or aborted request can leave an already expired context.
      // All contexts also have a bounded lifetime on the server.
      await this.call('DELETE', '/_search/scroll', { scroll_id: [id] }).catch(() => {})
    }
  }
  private async read(args: SearchSelection, size: number, scroll: Scroll): Promise<SearchPage> {
    const index = this.check(args.index)
    const data = scroll.id
      ? await this.call<Response>('POST', '/_search/scroll', { scroll_id: scroll.id, scroll: lifetime })
      : await this.call<Response>(
          'POST',
          '/' + index + '/_search?scroll=' + lifetime + '&allow_partial_search_results=false',
          {
            size,
            track_total_hits: true,
            query: indexQuery(args),
            _source: args.fields.length ? args.fields : true,
            sort: args.sort
              ? [{ [args.sort.field]: args.sort.desc ? 'desc' : 'asc' }]
              : args.query.trim()
                ? ['_score', '_doc']
                : ['_doc'],
          },
        )
    if (data._scroll_id) scroll.id = data._scroll_id
    if (data.timed_out || data._shards?.failed) throw new Error(tr('部分分片未完成检索，请缩小范围后重试。'))
    const total = data.hits.total.value
    if (
      !Number.isSafeInteger(total) ||
      total < 0 ||
      data.hits.total.relation !== 'eq' ||
      (scroll.total !== undefined && total !== scroll.total)
    )
      throw new Error(tr('无法确定准确的命中数，请重新检索。'))
    scroll.total = total
    const documents = data.hits.hits.map((hit) => {
      if (!this.indices.get(args.index)?.has(hit._index) || typeof hit._id !== 'string')
        throw new Error(tr('索引响应异常，请刷新后重试。'))
      const json = JSON.stringify({ _index: hit._index, _id: hit._id, _source: hit._source ?? null })
      return {
        index: hit._index,
        id: hit._id,
        json,
        score: typeof hit._score === 'number' ? hit._score : undefined,
      }
    })
    const offset = scroll.offset
    scroll.offset += documents.length
    if (scroll.offset > total || (scroll.offset < total && (!scroll.id || !documents.length)))
      throw new Error(tr('检索结果不完整，请重新检索。'))
    return { documents, total, offset, took: typeof data.took === 'number' ? data.took : 0 }
  }
  async search(args: Params<'indexSearch'>): Promise<SearchPage> {
    const key = signature(args, args.size)
    let scroll = this.current
    // Only expose a one-use opaque ticket. Never accept a raw cluster scroll id
    // or reuse it with another selection, connection or user.
    if (args.cursor) {
      if (!scroll || scroll.key !== key || scroll.ticket !== args.cursor)
        throw new Error(tr('检索条件已改变或翻页已过期，请重新检索。'))
      scroll.ticket = undefined
    } else {
      await this.release(scroll)
      this.current = scroll = { key, offset: 0 }
    }
    try {
      const page = await this.read(args, args.size, scroll)
      if (scroll.offset < page.total) page.cursor = scroll.ticket = randomUUID()
      else await this.release(scroll)
      return page
    } catch (err) {
      await this.release(scroll)
      throw err
    }
  }
  async *documents(args: Params<'indexExport'>) {
    const scroll: Scroll = { offset: 0, key: '' }
    try {
      do {
        const page = await this.read(args, 50, scroll)
        if (page.total !== args.expected) throw new Error(tr('文档数量已变化，请重新检索后导出。'))
        for (const doc of page.documents) yield [doc.json]
      } while (scroll.total !== undefined && scroll.offset < scroll.total)
    } finally {
      await this.release(scroll)
    }
  }
}
