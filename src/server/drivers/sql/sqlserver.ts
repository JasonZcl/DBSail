import { tr } from '../../../shared/i18n'
import type { Connection, Request } from 'tedious'
import type { Socket } from 'node:net'
import { PassThrough } from 'node:stream'
import type { Cell, Grid, Table } from '../../../shared/model'
import { tableName } from '../../../shared/sql/statements'
import { tableDefinition } from '../definition'
import { col, collector, Driver, EMPTY, obj, type TransactionOp } from '../base'

function paramType(value: Cell) {
  if (typeof value === 'boolean') return 'Bit'
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return 'Float'
    return value >= -2147483648 && value <= 2147483647 ? 'Int' : 'BigInt'
  }
  return 'NVarChar'
}
function fieldValue(value: unknown, type: string) {
  if (!(value instanceof Date)) return value
  const iso = value.toISOString()
  if (type === 'Date') return iso.slice(0, 10)
  const extra = Math.round(((value as Date & { nanosecondsDelta?: number }).nanosecondsDelta ?? 0) * 1e7)
  const suffix = extra ? String(extra).padStart(4, '0') : ''
  if (type === 'Time') return iso.slice(11, -1) + suffix
  return iso.slice(0, -1) + suffix + (type === 'DateTimeOffset' ? 'Z' : '')
}

export class SqlServerDriver extends Driver {
  private api!: typeof import('tedious')
  private db!: Connection
  private active?: Request
  private broken = false
  get disconnected() {
    return this.broken
  }
  private version = ''
  private defaultSchema?: string
  private tables: Table[] = []
  private get schema() {
    return this.profile.schema || 'dbo'
  }

  async open(testOnly = false) {
    this.api = await import('tedious')
    const p = this.profile
    const tunnel = this.tunnel
    this.db = new this.api.Connection({
      server: p.host,
      authentication: { type: 'default', options: { userName: p.user, password: this.password } },
      options: {
        appName: 'DBSail',
        database: p.database || undefined,
        port: p.port,
        encrypt: p.tls,
        trustServerCertificate: false,
        cryptoCredentialsDetails: p.ca && p.tls ? { ca: p.ca } : {},
        connector: tunnel ? async () => (await tunnel.stream()) as unknown as Socket : undefined,
        connectTimeout: 12000,
        requestTimeout: 0,
        cancelTimeout: 4000,
        rowCollectionOnRequestCompletion: false,
        rowCollectionOnDone: false,
        useColumnNames: false,
        useUTC: true,
        enableQuotedIdentifier: true,
        enableAnsiWarnings: true,
        enableAnsiNull: true,
        enableArithAbort: true,
        dateFormat: 'ymd',
      },
    })
    this.db.on('error', () => {
      this.broken = true
    })
    this.db.on('end', () => {
      this.broken = true
    })
    await new Promise<void>((resolve, reject) =>
      this.db.connect((error) => (error ? reject(error) : resolve())),
    )
    const [[version, defaultSchema]] = await this.rows(
      "SELECT CONVERT(nvarchar(64),SERVERPROPERTY('ProductVersion')), SCHEMA_NAME()",
    )
    this.version = 'SQL Server ' + String(version)
    this.defaultSchema = defaultSchema ? String(defaultSchema) : undefined
    if (!testOnly || p.schema) await this.useSchema(this.schema)
  }
  async useSchema(schema: string) {
    if ((await this.scalar('SELECT SCHEMA_ID(@dbsail_1)', [schema])) === null)
      throw new Error(tr('找不到架构 ') + schema)
    this.profile.schema = schema
  }
  async close() {
    this.broken = true
    this.db?.close()
  }
  async cancel() {
    this.active?.cancel()
    this.active?.resume()
  }
  async transaction(op: TransactionOp) {
    const sql = {
      begin: 'BEGIN TRANSACTION',
      commit: 'COMMIT TRANSACTION',
      rollback: 'IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION',
      save: 'SAVE TRANSACTION dbsail_batch',
      rollbackTo: 'ROLLBACK TRANSACTION dbsail_batch',
      release: '',
    }[op]
    if (sql) await this.query(sql)
  }

  // Bound values are sent as RPC parameters. Raw SQL batches are needed for
  // session settings, temp tables and SHOWPLAN, which have batch-level scope.
  private async *read(sql: string, params: Cell[], grid: Grid) {
    if (this.broken) throw new Error(tr('连接已断开，请重新连接'))
    if (params.length > 2100) throw new Error(tr('SQL Server 单次最多绑定 2,100 个参数，请减少字段或条件。'))
    const output = new PassThrough({ objectMode: true, highWaterMark: 16 })
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    let ended = false
    let extra = false
    const request = new this.api.Request(sql, (err, affected) => {
      ended = true
      if (!grid.fields.length) grid.affected = affected ?? 0
      if (err) output.destroy(err)
      else if (extra)
        output.destroy(new Error(tr('SQL Server 返回了多个结果集，请用分号分隔查询并分别执行。')))
      else output.end()
      resolve()
    })
    for (const [i, value] of params.entries()) {
      const type = paramType(value)
      request.addParameter(
        'dbsail_' + (i + 1),
        this.api.TYPES[type],
        value,
        type === 'NVarChar'
          ? { length: typeof value === 'string' && value.length > 4000 ? Infinity : 4000 }
          : undefined,
      )
    }
    request.on('columnMetadata', (columns) => {
      if (grid.fields.length) {
        extra = true
        return
      }
      grid.fields = Object.values(columns).map((c) => {
        const type = c.type.name
        if ((/^(DecimalN|NumericN)$/.test(type) && (c.precision ?? 0) > 15) || /^(Money|MoneyN)$/.test(type))
          grid.notice = tr(
            'SQL Server 直接查询的高精度数值可能舍入。需要原始精度时请使用 CONVERT(varchar(64), 列名, 2) 或打开表格。',
          )
        return { name: c.colName, type, binary: /^(?:var)?binary|^image$/i.test(type) }
      })
    })
    request.on('row', (fields: { value: unknown }[]) => {
      if (extra || output.destroyed) return
      const row = fields.map((field, i) => fieldValue(field.value, grid.fields[i]?.type ?? ''))
      if (!output.write(row)) request.pause()
    })
    output.on('drain', () => request.resume())
    this.active = request
    try {
      if (params.length) this.db.execSql(request)
      else this.db.execSqlBatch(request)
      try {
        for await (const row of output) yield row as unknown[]
      } finally {
        if (!ended) {
          request.cancel()
          request.resume()
          await promise
        }
      }
    } finally {
      this.active = undefined
      output.destroy()
    }
  }
  async *stream(sql: string, params: Cell[]) {
    yield* this.read(sql, params, EMPTY())
  }
  async query(sql: string, params: Cell[] = [], max = 10000) {
    const grid = EMPTY()
    const add = collector(grid, max)
    for await (const row of this.read(sql, params, grid)) {
      if (!add(row) && /^\s*SELECT\b/i.test(sql) && !/\bINTO\b/i.test(sql)) break
    }
    return grid
  }
  async insertMany(prefix: string, rows: Cell[][], types: string[]) {
    // A multi-row VALUES constructor coerces each column to one type before
    // assignment. An INT in the same batch must not coerce a 38-digit decimal
    // or strip leading zeros from an NVARCHAR value.
    const strings = rows[0].map((_, i) => rows.some((row) => typeof row[i] === 'string'))
    return super.insertMany(
      prefix,
      rows.map((row) =>
        row.map((v, i) => {
          if (!strings[i] || v === null) return v
          return typeof v === 'boolean' ? String(Number(v)) : String(v)
        }),
      ),
      types,
    )
  }
  async explain(sql: string, params: Cell[]) {
    // Under SHOWPLAN_ALL an RPC returns no plan. Declare only parameter types
    // in a text batch, keeping parameter values out of plan text and history.
    const declarations = params.map((value, i) => {
      const type = paramType(value)
      const declared =
        type === 'NVarChar'
          ? typeof value === 'string' && value.length > 4000
            ? 'nvarchar(max)'
            : 'nvarchar(4000)'
          : type
      return '@dbsail_' + (i + 1) + ' ' + declared
    })
    await this.query('SET SHOWPLAN_ALL ON')
    try {
      return await this.query(
        (params.length ? 'DECLARE ' + declarations.join(', ') + ';\n' : '') + sql,
        [],
        5000,
      )
    } finally {
      try {
        await this.query('SET SHOWPLAN_ALL OFF')
      } catch {
        await this.close()
        throw new Error(tr('无法重置 SQL Server 执行计划模式，请重新连接。'))
      }
    }
  }
  async directory() {
    let databases: string[]
    let limited = false
    try {
      databases = (
        await this.rows('SELECT name FROM sys.databases WHERE state=0 AND HAS_DBACCESS(name)=1 ORDER BY name')
      ).map(([name]) => String(name))
    } catch (error) {
      if (![229, 297, 300, 916].includes((error as { number?: number }).number ?? 0)) throw error
      // A login may read sys.schemas in this DB but not the server directory.
      databases = [this.profile.database]
      limited = true
    }
    const groups = await this
      .rows(`SELECT s.name,COUNT(CASE WHEN o.type='U' THEN 1 END),COUNT(CASE WHEN o.type='V' THEN 1 END)
      FROM sys.schemas s LEFT JOIN sys.objects o ON o.schema_id=s.schema_id AND o.is_ms_shipped=0 AND o.type IN ('U','V')
      WHERE s.name NOT IN (N'sys',N'INFORMATION_SCHEMA') AND s.schema_id<16384 GROUP BY s.name ORDER BY s.name`)
    return {
      databases,
      limited,
      schemaStats: groups.map(([name, tables, views]) => ({
        name: String(name),
        tables: Number(tables),
        views: Number(views),
      })),
    }
  }
  async probe() {
    const { databases, schemaStats } = await this.directory()
    return { version: this.version, databases, schemaStats, schemas: schemaStats.map((s) => s.name) }
  }
  async catalog(schema = this.schema) {
    const tables = new Map<string, Table>()
    const scope = [schema]
    const objects = await this.rows(
      `SELECT o.name,o.type,CONVERT(nvarchar(4000),e.value)
      FROM sys.objects o LEFT JOIN sys.extended_properties e ON e.class=1 AND e.major_id=o.object_id AND e.minor_id=0 AND e.name=N'MS_Description'
      WHERE o.schema_id=SCHEMA_ID(@dbsail_1) AND o.type IN ('U','V') AND o.is_ms_shipped=0 ORDER BY o.name`,
      scope,
    )
    for (const [name, kind, comment] of objects) {
      const t = obj(String(name), String(kind).trim() === 'V' ? 'view' : 'table', String(comment ?? ''))
      t.schema = schema
      tables.set(t.name, t)
    }
    const columns = await this.rows(
      `SELECT o.name,c.name,t.name,c.max_length,c.precision,c.scale,c.is_nullable,c.is_identity,
      c.is_computed,c.generated_always_type,COALESCE(cc.definition,OBJECT_DEFINITION(c.default_object_id)),CONVERT(nvarchar(4000),ep.value)
      FROM sys.objects o JOIN sys.columns c ON c.object_id=o.object_id JOIN sys.types t ON c.user_type_id=t.user_type_id
      LEFT JOIN sys.computed_columns cc ON cc.object_id=c.object_id AND cc.column_id=c.column_id
      LEFT JOIN sys.extended_properties ep ON ep.class=1 AND ep.major_id=c.object_id AND ep.minor_id=c.column_id AND ep.name=N'MS_Description'
      WHERE o.schema_id=SCHEMA_ID(@dbsail_1) AND o.type IN ('U','V') AND c.is_hidden=0
      ORDER BY o.name,c.column_id`,
      scope,
    )
    for (const [
      table,
      name,
      raw,
      length,
      precision,
      scale,
      nullable,
      identity,
      computed,
      generated,
      def,
      comment,
    ] of columns) {
      let type = String(raw).toUpperCase()
      if (type === 'TIMESTAMP') type = 'ROWVERSION'
      else if (/^(?:N?(?:VAR)?CHAR|(?:VAR)?BINARY)$/.test(type))
        type += '(' + (Number(length) < 0 ? 'MAX' : Number(length) / (type.startsWith('N') ? 2 : 1)) + ')'
      else if (type === 'NUMERIC' || type === 'DECIMAL') type += '(' + precision + ',' + scale + ')'
      else if (/^(TIME|DATETIME2|DATETIMEOFFSET)$/.test(type)) type += '(' + scale + ')'
      tables.get(String(table))?.columns.push(
        col(String(name), type, {
          nullable: !!nullable,
          auto: !!identity,
          generated: !!identity || !!computed || !!generated || type === 'ROWVERSION',
          default: def === null ? null : String(def),
          comment: String(comment ?? ''),
        }),
      )
    }
    const indexes = await this.rows(
      `SELECT o.name,i.name,c.name,i.is_unique,i.is_primary_key
      FROM sys.objects o JOIN sys.indexes i ON i.object_id=o.object_id
      JOIN sys.index_columns ic ON ic.object_id=o.object_id AND ic.index_id=i.index_id
      JOIN sys.columns c ON c.object_id=o.object_id AND c.column_id=ic.column_id
      WHERE o.schema_id=SCHEMA_ID(@dbsail_1) AND ic.key_ordinal>0 AND i.is_hypothetical=0
      ORDER BY o.name,i.index_id,ic.key_ordinal`,
      scope,
    )
    for (const [table, name, column, unique, primary] of indexes) {
      const t = tables.get(String(table))
      if (!t) continue
      let idx = t.indexes.find((i) => i.name === name)
      if (!idx) {
        idx = { name: String(name), columns: [], primary: !!primary, unique: !!unique }
        t.indexes.push(idx)
      }
      idx.columns.push(String(column))
      const c = t.columns.find((c) => c.name === column)
      if (primary && c) c.pk = true
    }
    const refs = await this.rows(
      `SELECT a.name,f.name,ac.name,b.name,bc.name
      FROM sys.foreign_key_columns k JOIN sys.foreign_keys f ON k.constraint_object_id=f.object_id
      JOIN sys.objects a ON a.object_id=k.parent_object_id JOIN sys.objects b ON b.object_id=k.referenced_object_id
      JOIN sys.columns ac ON ac.object_id=a.object_id AND ac.column_id=k.parent_column_id
      JOIN sys.columns bc ON bc.object_id=b.object_id AND bc.column_id=k.referenced_column_id
      WHERE a.schema_id=SCHEMA_ID(@dbsail_1) AND a.schema_id=b.schema_id ORDER BY f.object_id,k.constraint_column_id`,
      scope,
    )
    for (const [table, name, column, to, target] of refs)
      tables
        .get(String(table))
        ?.refs.push({ name: String(name), column: String(column), table: String(to), target: String(target) })
    const list = [...tables.values()]
    if (schema === this.schema) this.tables = list
    return {
      version: this.version,
      database: this.profile.database,
      defaultSchema: this.defaultSchema,
      schema,
      tables: list,
    }
  }
  async ddl(t: Table) {
    const name = tableName('sqlserver', t.name, this.schema)
    if (t.kind === 'view') {
      const text = await this.scalar('SELECT OBJECT_DEFINITION(OBJECT_ID(@dbsail_1))', [name])
      if (!text) throw new Error(tr('无法读取视图定义，请检查 VIEW DEFINITION 权限。'))
      return String(text)
    }
    return tableDefinition('sqlserver', t, this.tables, this.schema)
  }
}
