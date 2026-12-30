import { tr } from '../../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { connect as connectTls } from 'node:tls'
import { MAX_BYTES, type Cell, type Grid, type Table } from '../../../shared/model'
import { Driver, EMPTY, col, collector, obj } from '../base'

const format = 'JSONCompactEachRowWithNamesAndTypes'

// A server-side readonly=1 profile may forbid all output_format_* overrides.
// Node 24 exposes the unrounded JSON token, even when parsing a 256-bit integer.
function parseRow(line: string, grid: Grid): unknown {
  if (!grid.fields.length) return JSON.parse(line)
  // Retain original tokens inside arrays, tuples and maps. Only the outer
  // array's indices correspond to the types returned in the response header.
  const row: unknown = JSON.parse(line, (_key, value, context) => {
    if (typeof value === 'number' && context.source && String(value) !== context.source)
      return JSON.rawJSON(context.source)
    return value
  })
  if (!Array.isArray(row)) return row
  return row.map((item, i) => {
    const source = JSON.isRawJSON(item) ? item.rawJSON : undefined
    const n = source === undefined ? item : Number(source)
    if (typeof n !== 'number') return n
    if (
      (Number.isInteger(n) && !Number.isSafeInteger(n)) ||
      /Decimal|U?Int(?:64|128|256)\b/i.test(grid.fields[i]?.type ?? '')
    )
      return source ?? String(n)
    return n
  })
}

// ClickHouse reads HTTP query parameters in Escaped format. Send multipart
// fields instead of putting SQL, parameters or credentials in the URL.
function payload(sql: string, params: Cell[]) {
  if (!params.length) return { type: 'text/plain; charset=utf-8', body: sql }
  const boundary = 'dbsail-' + randomUUID()
  const field = (name: string, value: string) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
  const parts = [field('query', sql)]
  for (const [i, v] of params.entries()) {
    const value =
      v === null
        ? '\\N'
        : String(v)
            .replaceAll('\\', '\\\\')
            .replaceAll('\t', '\\t')
            .replaceAll('\n', '\\n')
            .replaceAll('\r', '\\r')
            .replaceAll('\0', '\\0')
    parts.push(field('param_dbsail_' + (i + 1), value))
  }
  return {
    type: 'multipart/form-data; boundary=' + boundary,
    body: parts.join('') + '--' + boundary + '--\r\n',
  }
}

async function* lines(response: IncomingMessage) {
  response.setEncoding('utf8')
  let pending = ''
  for await (const chunk of response) {
    const scanned = pending.length
    pending += chunk
    let start = 0
    for (let end = pending.indexOf('\n', scanned); end >= 0; end = pending.indexOf('\n', start)) {
      if (end - start > MAX_BYTES) throw new Error(tr('ClickHouse 单行超过结果大小限制'))
      if (end > start) yield pending.slice(start, end)
      start = end + 1
    }
    pending = pending.slice(start)
    if (pending.length > MAX_BYTES) throw new Error(tr('ClickHouse 单行超过结果大小限制'))
  }
  if (pending) yield pending
}

export class ClickHouseDriver extends Driver {
  private active?: AbortController
  private version = ''
  private cancelOnClose = true
  async open() {
    // Probe once with cancellation on disconnect. Never retry user SQL, nor
    // relax readonly=1 on servers that prohibit changing session settings.
    const version = () => this.scalar('SELECT version()')
    try {
      this.version = 'ClickHouse ' + (await version())
    } catch (error) {
      if (!/cancel_http_readonly_queries_on_client_close/i.test(String(error))) throw error
      this.cancelOnClose = false
      this.version = 'ClickHouse ' + (await version())
    }
  }
  async close() {
    await this.cancel()
  }
  async cancel() {
    this.active?.abort()
  }
  private async request(sql: string, params: Cell[], signal: AbortSignal) {
    const p = this.profile
    const stream = await this.tunnel?.stream()
    const request = p.tls ? httpsRequest : httpRequest
    const tls = {
      rejectUnauthorized: true,
      ca: p.ca || undefined,
      servername: isIP(p.host) ? undefined : p.host,
    }
    const options = new URLSearchParams({
      database: p.database || 'default',
      default_format: format,
      readonly: '1',
    })
    if (this.cancelOnClose) options.set('cancel_http_readonly_queries_on_client_close', '1')
    const { body, type } = payload(sql, params)
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(
        {
          hostname: p.host,
          port: p.port,
          path: '/?' + options,
          method: 'POST',
          auth: p.user + ':' + this.password,
          headers: {
            'Content-Type': type,
            'Content-Length': Buffer.byteLength(body),
            'User-Agent': 'DBSail',
          },
          signal,
          ...tls,
          ...(stream
            ? {
                createConnection: () =>
                  p.tls ? connectTls({ ...tls, host: p.host, socket: stream }) : stream,
              }
            : {}),
        },
        resolve,
      )
      req.on('error', reject)
      req.end(body)
    })
  }
  private async *read(sql: string, params: Cell[], grid: Grid) {
    const controller = new AbortController()
    this.active = controller
    let response: IncomingMessage | undefined
    try {
      response = await this.request(sql, params, controller.signal)
      if (response.statusCode !== 200) {
        if (response.statusCode === 401 || response.statusCode === 403)
          throw new Error(tr('ClickHouse 认证失败或权限不足，请检查账号和密码'))
        let message = ''
        for await (const chunk of response) {
          message += chunk.toString()
          if (message.length >= 3000) break
        }
        throw new Error(message.trim().slice(0, 3000) || 'ClickHouse HTTP ' + response.statusCode)
      }
      const actual = response.headers['x-clickhouse-format']
      if (actual && actual !== format) throw new Error(tr('请去掉 SQL 中的 FORMAT，由工作台读取查询结果。'))
      let names: string[] | undefined
      let hasTypes = false
      for await (const line of lines(response)) {
        // The HTTP status may already have been sent when a query fails.
        if (!line.startsWith('[')) throw new Error(line.slice(0, 3000) || tr('ClickHouse 返回格式错误'))
        const row = parseRow(line, grid)
        if (!Array.isArray(row) || (names && row.length !== names.length))
          throw new Error(tr('ClickHouse 结果列数与元数据不一致'))
        if (!names) names = row.map(String)
        else if (!hasTypes) {
          grid.fields = names.map((name, i) => ({ name, type: String(row[i]) }))
          hasTypes = true
        } else yield row
      }
      if (!hasTypes) throw new Error(tr('未收到 ClickHouse 查询列信息，请确认 HTTP 端口和结果格式'))
    } finally {
      response?.destroy()
      this.active = undefined
    }
  }
  async *stream(sql: string, params: Cell[]) {
    yield* this.read(sql, params, EMPTY())
  }
  async query(sql: string, params: Cell[] = [], max = 10000) {
    const grid = EMPTY()
    const add = collector(grid, max)
    for await (const row of this.read(sql, params, grid)) if (!add(row)) break
    return grid
  }
  async probe() {
    return {
      version: this.version,
      databases: (await this.rows('SHOW DATABASES')).map(([db]) => String(db)),
      schemas: [],
    }
  }
  async catalog() {
    const database = this.profile.database || 'default'
    const defs = new Map<string, Table>()
    const tables = await this.rows(
      `SELECT name,engine,comment,primary_key,sorting_key FROM system.tables
       WHERE database = currentDatabase() AND NOT is_temporary ORDER BY name`,
    )
    for (const [name, engine, comment, primary, sorting] of tables) {
      const table = obj(
        String(name),
        /View$/.test(String(engine)) ? 'view' : 'table',
        String(comment || engine),
      )
      table.transactional = false
      // A MergeTree primary key is a sparse index, not a uniqueness guarantee.
      // Do not expose it as a row identity to the editor, diff or copy tools.
      if (primary) table.indexes.push({ name: 'PRIMARY KEY', columns: [String(primary)], unique: false })
      if (sorting && sorting !== primary)
        table.indexes.push({ name: 'ORDER BY', columns: [String(sorting)], unique: false })
      defs.set(table.name, table)
    }
    const columns = await this.rows(
      `SELECT table,name,type,default_kind,default_expression,comment FROM system.columns
       WHERE database = currentDatabase() ORDER BY table,position`,
    )
    for (const [table, name, type, kind, expression, comment] of columns)
      defs.get(String(table))?.columns.push(
        col(String(name), String(type), {
          nullable: /^(?:LowCardinality\()?Nullable\(/i.test(String(type)),
          default: kind ? String(expression) : null,
          generated: kind === 'MATERIALIZED' || kind === 'ALIAS' || kind === 'EPHEMERAL',
          comment: String(comment || ''),
        }),
      )
    return {
      version: this.version,
      schema: database,
      database,
      tables: [...defs.values()].map((t) => ({ ...t, schema: database })),
    }
  }
  async ddl(t: Table) {
    return (
      String(
        await this.scalar(
          'SHOW CREATE TABLE ' + this.q(this.profile.database || 'default') + '.' + this.q(t.name),
        ),
      ) + ';'
    )
  }
}
