import { tr } from '../../../shared/i18n'
import type { DuckDBConnection, DuckDBInstance, DuckDBResult, DuckDBValue } from '@duckdb/node-api'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, open, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Cell, Table } from '../../../shared/model'
import { literal } from '../../../shared/sql/statements'
import { publish } from '../../data/files'
import { Driver, EMPTY, col, collector, obj } from '../base'

// The shared object lives only in one isolated worker. The last connection
// releases the file before its close acknowledgement is sent to the parent.
export class DuckFile {
  private opening?: Promise<DuckDBInstance>
  private path?: string
  private readOnly?: boolean
  private users = 0
  async acquire(file: string, readOnly: boolean, open: () => Promise<DuckDBInstance>) {
    if (this.opening && (file !== this.path || this.readOnly !== readOnly))
      throw Error(tr('工作区路径已更改，请重新选择 DuckDB 文件'))
    this.path = file
    this.readOnly = readOnly
    const task = (this.opening ??= open())
    this.users++
    try {
      return await task
    } catch (e) {
      if (!--this.users) this.opening = undefined
      throw e
    }
  }
  release(instance: DuckDBInstance) {
    if (!--this.users) {
      this.opening = undefined
      instance.closeSync()
    }
  }
}
// Loading the native library is deferred until this engine is selected.
export class DuckDriver extends Driver {
  file = new DuckFile()
  private api!: typeof import('@duckdb/node-api')
  private instance?: DuckDBInstance
  private db!: DuckDBConnection
  private get schema() {
    return this.profile.schema || 'main'
  }
  private async start(file: string) {
    try {
      this.api = await import('@duckdb/node-api')
    } catch {
      throw new Error(tr('无法加载 DuckDB 本机驱动，请使用与当前系统和架构匹配的安装包。'))
    }
    // Disable file/network functions and extension installation before opening
    // the catalog. Lock configuration once per file, not per connection.
    this.instance = await this.file.acquire(file, this.profile.readOnly, () =>
      this.api.DuckDBInstance.create(file, {
        lock_configuration: 'true',
        access_mode: this.profile.readOnly ? 'READ_ONLY' : 'READ_WRITE',
        threads: '2',
        memory_limit: '512MB',
        temp_directory: '',
        allow_community_extensions: 'false',
        autoinstall_known_extensions: 'false',
        autoload_known_extensions: 'false',
        allow_persistent_secrets: 'false',
        enable_external_access: 'false',
      }),
    )
    this.db = await this.instance.connect()
    if (this.profile.schema) await this.useSchema(this.schema)
  }
  async useSchema(schema: string) {
    // SET schema parses a catalog path. A dot inside a name is data.
    await this.query('SET schema = ' + literal('duckdb', this.q(schema)))
    this.profile.schema = schema
  }
  async prepareStatement() {
    if ((await this.scalar('SELECT current_schema()')) !== this.schema)
      throw Error(tr('架构「{0}」不存在或当前账号没有使用权限。', this.schema))
  }
  async createFile() {
    // DuckDB will not initialize an existing zero-byte file. Publish a closed
    // database from a private directory without overwriting the destination.
    const file = this.profile.file
    const dir = await mkdtemp(join(dirname(file), '.dbsail-'))
    const tmp = join(dir, 'new.duckdb')
    try {
      try {
        await this.start(tmp)
      } finally {
        await this.close()
      }
      await chmod(tmp, 0o600)
      if (existsSync(file + '.wal')) throw new Error(tr('同名 DuckDB 日志已存在，请使用新文件名。'))
      await publish(tmp, file)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  async open() {
    if (!existsSync(this.profile.file)) throw new Error(tr('找不到 DuckDB 文件，请先新建或选择已有文件。'))
    try {
      await this.start(this.profile.file)
    } catch (error) {
      await this.close()
      if (/lock on file|conflicting lock|being used by another process/i.test(String(error)))
        throw new Error(tr('DuckDB 文件正在使用中。请先断开占用该文件的写连接，或让所有连接都使用只读模式。'))
      throw error
    }
  }
  async close() {
    if (!this.instance) return
    try {
      this.db?.closeSync()
    } finally {
      this.file.release(this.instance)
      this.instance = undefined
    }
  }
  async cancel() {
    this.db?.interrupt()
  }
  // Only run in a disposable, read-only worker. The shared lock excludes a
  // writer during the copy. Closing a second descriptor can release a POSIX
  // file lock, so never do this in an interactive DuckDB session.
  async copyFile(target: string, maxBytes: number, progress: (done: number, total: number) => void) {
    if (!this.profile.readOnly) throw new Error(tr('请先断开 DuckDB 写连接再备份。'))
    const file = this.profile.file
    if (existsSync(file + '.wal'))
      throw new Error(tr('此文件还有 DuckDB 写入日志，请先用原数据库正常关闭后再备份。'))
    await this.open()
    const input = await open(file, 'r')
    try {
      const { size } = await input.stat()
      if (!size || size > maxBytes) throw new Error(tr('DuckDB 文件为空或超过 2 GiB 上限。'))
      const output = await open(target, 'wx', 0o600)
      try {
        const buffer = Buffer.allocUnsafe(1024 * 1024)
        const total = size / buffer.length
        progress(0, total)
        let offset = 0
        while (offset < size) {
          const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, size - offset))
          if (!bytesRead) throw new Error(tr('DuckDB 文件读取不完整，已停止复制。'))
          await output.writeFile(buffer.subarray(0, bytesRead))
          offset += bytesRead
          if (offset < size) progress(offset / buffer.length, total)
        }
        await output.sync()
        if ((await input.stat()).size !== size || existsSync(file + '.wal'))
          throw new Error(tr('DuckDB 文件在复制时发生变化，请重试。'))
        progress(total, total)
      } finally {
        await output.close()
      }
    } finally {
      await input.close()
      await this.close()
    }
    const copy = new DuckDriver({ ...this.profile, file: target }, '')
    try {
      await copy.open()
      await copy.probe()
    } finally {
      await copy.close()
    }
  }
  private async execute(sql: string, params: Cell[]) {
    // Never let the binding implicitly execute leading statements before
    // binding the last one. Each statement passes Session's checks separately.
    const statements = await this.db.extractStatements(sql)
    if (statements.count !== 1) throw new Error(tr('请一次执行一条完整的 DuckDB 语句'))
    const prepared = await statements.prepare(0)
    try {
      if (prepared.parameterCount !== params.length)
        throw new Error(tr('参数数量不匹配，请使用 :参数名 绑定'))
      if (params.length) prepared.bind(params)
      return await prepared.stream()
    } finally {
      prepared.destroySync()
    }
  }
  private value(v: DuckDBValue) {
    if (v instanceof this.api.DuckDBBlobValue) return v.bytes
    // Use the database representation of exact decimals, temporal and nested
    // values, instead of converting through JS Number or Date.
    return v !== null && typeof v === 'object' ? String(v) : v
  }
  private async *read(result: DuckDBResult) {
    for await (const rows of result.yieldRows()) for (const row of rows) yield row.map((v) => this.value(v))
  }
  async *stream(sql: string, params: Cell[]) {
    const result = await this.execute(sql, params)
    try {
      yield* this.read(result)
    } finally {
      result.closeSync()
    }
  }
  async query(sql: string, params: Cell[] = [], max = 10000) {
    const result = await this.execute(sql, params)
    const grid = EMPTY()
    try {
      if (result.returnType === this.api.ResultReturnType.QUERY_RESULT) {
        grid.fields = result.columnNames().map((name, i) => ({ name, type: String(result.columnType(i)) }))
        const add = collector(grid, max)
        for await (const row of this.read(result)) if (!add(row)) break
      } else grid.affected = result.rowsChanged
      return grid
    } finally {
      result.closeSync()
    }
  }
  async probe() {
    return {
      version: 'DuckDB ' + (await this.scalar('SELECT version()')),
      databases: [basename(this.profile.file)],
      schemas: (
        await this.rows(
          'SELECT schema_name FROM duckdb_schemas() WHERE database_name=current_database() ORDER BY schema_name',
        )
      ).map(([n]) => String(n)),
    }
  }
  async directory() {
    const stats = await this.rows(`WITH objects AS (
      SELECT schema_name,1 AS tables,0 AS views FROM duckdb_tables() WHERE database_name=current_database() AND NOT internal
      UNION ALL SELECT schema_name,0,1 FROM duckdb_views() WHERE database_name=current_database() AND NOT internal
    ) SELECT s.schema_name,coalesce(sum(o.tables),0),coalesce(sum(o.views),0)
      FROM duckdb_schemas() s LEFT JOIN objects o USING(schema_name)
      WHERE s.database_name=current_database() GROUP BY s.schema_name ORDER BY s.schema_name`)
    return {
      databases: [basename(this.profile.file)],
      schemaStats: stats.map(([name, tables, views]) => ({
        name: String(name),
        tables: Number(tables),
        views: Number(views),
      })),
    }
  }
  async catalog(schema = this.schema) {
    const catalog = String(await this.scalar('SELECT current_database()'))
    const defs = new Map<string, Table>()
    const scope = 'database_name=current_database() AND schema_name=$1'
    const args = [schema]
    const tables = await this.rows(
      `SELECT table_name, 'table', comment FROM duckdb_tables() WHERE ${scope} AND NOT internal
       UNION ALL SELECT view_name, 'view', comment FROM duckdb_views() WHERE ${scope} AND NOT internal
       ORDER BY 2, 1`,
      args,
    )
    for (const [name, kind, comment] of tables)
      defs.set(String(name), obj(String(name), kind === 'view' ? 'view' : 'table', String(comment ?? '')))
    const columns = await this.rows(
      `SELECT table_name,column_name,data_type,is_nullable,column_default,is_generated,comment
       FROM duckdb_columns() WHERE ${scope} AND NOT internal ORDER BY table_name,column_index`,
      args,
    )
    for (const [table, name, type, nullable, def, generated, comment] of columns)
      defs.get(String(table))?.columns.push(
        col(String(name), String(type), {
          nullable: !!nullable,
          default: def === null ? null : String(def),
          generated: !!generated,
          auto: /^nextval\(/i.test(String(def)),
          comment: String(comment ?? ''),
        }),
      )
    const constraints = await this.rows(
      `SELECT table_name,constraint_type,constraint_name,unnest(constraint_column_names),
       referenced_table,unnest(referenced_column_names)
       FROM duckdb_constraints() WHERE ${scope} AND constraint_type IN ('PRIMARY KEY','UNIQUE','FOREIGN KEY')`,
      args,
    )
    for (const [table, kind, name, column, ref, target] of constraints) {
      const t = defs.get(String(table))
      if (!t) continue
      if (kind === 'FOREIGN KEY') {
        t.refs.push({
          name: String(name),
          column: String(column),
          table: String(ref),
          target: String(target),
        })
        continue
      }
      const primary = kind === 'PRIMARY KEY'
      const field = t.columns.find((c) => c.name === column)
      if (primary && field) field.pk = true
      let index = t.indexes.find((i) => i.name === name)
      if (!index) {
        index = { name: String(name), unique: true, primary, columns: [] }
        t.indexes.push(index)
      }
      index.columns.push(String(column))
    }
    const indexes = await this.rows(
      `SELECT table_name,index_name,is_unique,sql,unnest(coalesce(try_cast(expressions AS VARCHAR[]),[expressions]))
       FROM duckdb_indexes() WHERE ${scope} ORDER BY table_name,index_name`,
      args,
    )
    for (const [table, name, unique, sql, expression] of indexes) {
      const t = defs.get(String(table))
      if (!t) continue
      let index = t.indexes.find((i) => i.name === name)
      if (!index) {
        index = { name: String(name), unique: !!unique, sql: String(sql), columns: [] }
        t.indexes.push(index)
      }
      index.columns.push(String(expression).replace(/^"|"$/g, '').replaceAll('""', '"'))
    }
    return {
      version: (await this.probe()).version,
      catalog,
      schema,
      database: basename(this.profile.file),
      tables: [...defs.values()].map((t) => ({ ...t, catalog, schema })),
    }
  }
  async ddl(t: Table) {
    const kind = t.kind === 'table' ? 'table' : 'view'
    const sql = await this.scalar(
      `SELECT sql FROM duckdb_${kind}s() WHERE database_name=current_database() AND schema_name=$1 AND ${kind}_name=$2`,
      [this.schema, t.name],
    )
    if (!sql) throw new Error(tr('找不到对象定义，请刷新数据库结构'))
    return [sql, ...t.indexes.map((i) => i.sql).filter(Boolean)].join('\n\n')
  }
}
