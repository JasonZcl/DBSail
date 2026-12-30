import { canSwitchDatabase, hasSchemas, type DatabaseDirectory } from '../shared/model'
import { viewEvidence, type CatalogRead } from './catalog/viewUsage'
import { findObjects } from './catalog/objectSearch'
import { objectScope } from '../shared/sql/statements'
import { tr } from '../shared/i18n'
import { productionTarget } from '../shared/connections/production'
import { randomBytes } from 'node:crypto'
import { columnProblem, valueFields, valueScope, summarizeMatches } from '../shared/catalog/catalogTools'
import { compareTables } from './data/match'
import { copySql } from '../shared/data/copy'
import {
  type Catalog,
  type Cell,
  type Transfer,
  type Browse,
  type Profile,
  type Table,
  type Params,
  type TxOp,
  type QueryReply,
  type ExecArgs,
  type Engine,
  isPg,
  implicitDdl,
  queryOnly,
  MAX_BATCH,
  MAX_BYTES,
  MAX_QUERY,
  MAX_SQL,
} from '../shared/model'
import {
  bindStatement,
  changeSql,
  editLayout,
  reviewGroupSize,
  reviewRowsSql,
  findColumn,
  isDDL,
  isMysql,
  isRead,
  pageSql,
  quote,
  tableName,
  limitSelect,
  splitSql,
  verb,
  warning,
  isBinary,
} from '../shared/sql/statements'
import type { PullRows } from './bridge'
import { Tunnel } from './connections/ssh'
import { Driver, EMPTY, rowCost, cell } from './drivers/base'
import { MyDriver } from './drivers/sql/mysql'
import { PgDriver } from './drivers/sql/postgres'
import { SqliteDriver } from './drivers/sql/sqlite'
import { DuckDriver } from './drivers/sql/duckdb'
import { OracleDriver } from './drivers/sql/oracle'
import { SqlServerDriver } from './drivers/sql/sqlserver'
import { ClickHouseDriver } from './drivers/sql/clickhouse'
import { SearchDriver } from './drivers/explore/search'
import { PrometheusDriver } from './drivers/explore/prometheus'
import { NeoDriver } from './drivers/explore/neo4j'
import { FirebirdDriver } from './drivers/sql/firebird'
import { QuestDriver } from './drivers/sql/questdb'
import { MongoDriver } from './drivers/explore/mongodb'
import { RedisDriver } from './drivers/explore/redis'

const drivers = {
  sqlite: SqliteDriver,
  mysql: MyDriver,
  mariadb: MyDriver,
  postgres: PgDriver,
  tidb: MyDriver,
  oceanbase: MyDriver,
  seekdb: MyDriver,
  cockroachdb: PgDriver,
  duckdb: DuckDriver,
  clickhouse: ClickHouseDriver,
  redis: RedisDriver,
  mongodb: MongoDriver,
  opensearch: SearchDriver,
  elasticsearch: SearchDriver,
  neo4j: NeoDriver,
  prometheus: PrometheusDriver,
  questdb: QuestDriver,
  firebird: FirebirdDriver,
  sqlserver: SqlServerDriver,
  oracle: OracleDriver,
} satisfies Record<Engine, typeof Driver>

const explainPrefix: Record<Engine, string> = {
  sqlite: 'EXPLAIN QUERY PLAN ',
  postgres: 'EXPLAIN (FORMAT JSON) ',
  duckdb: 'EXPLAIN (FORMAT JSON) ',
  clickhouse: 'EXPLAIN json = 1 ',
  mysql: 'EXPLAIN ',
  mariadb: 'EXPLAIN ',
  tidb: 'EXPLAIN ',
  oceanbase: 'EXPLAIN FORMAT=JSON ',
  seekdb: 'EXPLAIN FORMAT=JSON ',
  cockroachdb: 'EXPLAIN ',
  sqlserver: '',
  oracle: '',
  redis: '',
  mongodb: '',
  opensearch: '',
  elasticsearch: '',
  neo4j: '',
  prometheus: '',
  questdb: 'EXPLAIN ',
  firebird: '',
}

const elapsed = (start: number) => Math.round((performance.now() - start) * 10) / 10
export function errorText(err: unknown) {
  const text = err instanceof Error ? err.message : String(err)
  if (text.includes('allowPublicKeyRetrieval'))
    return tr('MySQL 要求验证服务器身份。请在连接设置中启用 TLS 或提供可信的服务器公钥。')
  if (text.includes('ECONNREFUSED'))
    return tr('连接被拒绝，请确认数据库已启动，主机和端口正确。') + text.replace(/^connect /, '')
  if (text.includes('ENOTFOUND')) return tr('找不到主机，请检查主机地址。')
  if (/self.signed certificate/i.test(text)) return tr('服务器证书不受信任，请在连接设置里配置 CA 证书。')
  return text.slice(0, 3000)
}
export class ChangeError extends Error {
  constructor(
    message: string,
    readonly index: number,
    readonly conflict = false,
  ) {
    super(message)
  }
}
export class Session {
  readonly db: Driver
  private tunnel?: Tunnel
  private schema?: Catalog
  private reader?: AsyncGenerator<unknown[]>
  private tx = false
  private canceled = false
  private failedTx = false
  get disconnected() {
    return this.db.disconnected
  }
  get needsRollback() {
    return this.tx && this.failedTx
  }
  constructor(
    private readonly p: Profile,
    password = '',
    sshSecret?: string,
  ) {
    const DriverType = drivers[p.engine]
    if (!DriverType) throw new Error(tr('不支持的数据库引擎'))
    if (p.ssh) this.tunnel = new Tunnel(p, sshSecret)
    this.db = new DriverType(p, password, this.tunnel)
  }
  async connect() {
    await this.db.open()
    return this.refresh()
  }
  async test() {
    await this.db.open(true)
    return this.db.probe()
  }
  async close() {
    try {
      await this.stopRead()
    } finally {
      try {
        await this.db.close()
      } finally {
        this.tunnel?.close()
      }
    }
  }
  private async browseCatalog(args: CatalogRead, open: boolean) {
    const { engine, database } = this.p
    if (!canSwitchDatabase(engine) || (args.database !== database && !(this.db instanceof MyDriver)))
      throw new Error(tr('请选择目标数据库'))
    // Do not run catalog SQL inside a user transaction or a stream.
    if (this.tx || this.reader) return null
    if (open) await this.db.open(true)
    // Search needs no schema counts or database list. On a reused PostgreSQL
    // connection recheck CONNECT, and keep the directory check for MySQL reads
    // on behalf of a different database below.
    if (args.matchesOnly && args.search && database === args.database) {
      if (!open && this.db instanceof PgDriver) await this.db.checkDatabaseAccess()
      return { matches: await findObjects(this.db, database, args.search) }
    }
    const directory = await this.db.directory()
    if (this.db instanceof MyDriver && args.database !== database) {
      // SHOW DATABASES can be disabled even when the user may connect to a
      // specific database. Let the service try that exact target in isolation.
      if (directory.limited) return null
      if (!directory.databases.includes(args.database))
        throw new Error(tr('数据库「{0}」不存在或当前账号没有访问权限。', args.database))
    }
    if (this.db instanceof PgDriver && !open && !directory.databases.includes(database))
      await this.db.checkDatabaseAccess()
    if (args.viewTarget) {
      const schema = args.schema ?? ''
      if (hasSchemas(engine) && (!schema || !directory.schemaStats.some((s) => s.name === schema)))
        throw Error(tr('架构「{0}」不存在或当前账号没有使用权限。', schema))
      const allowed = args.schemas && new Set(args.schemas)
      const schemas =
        engine === 'postgres' && args.trace
          ? directory.schemaStats.map((s) => s.name).filter((name) => !allowed || allowed.has(name))
          : undefined
      if (schemas && !schemas.includes(schema)) throw Error(tr('当前架构未包含在所选范围中。'))
      return {
        directory,
        views: await viewEvidence(this.db, args.database, schema, args.viewTarget, args.trace, schemas),
      }
    }
    if (args.search) return { directory, matches: await findObjects(this.db, args.database, args.search) }
    if (!hasSchemas(engine)) {
      if (args.schema) throw new Error(tr('请选择目标数据库'))
      const catalog =
        this.db instanceof MyDriver ? await this.db.catalog(args.database) : await this.db.catalog()
      return { directory, catalog }
    }
    const list = directory.schemaStats
    const schema = args.schema ?? (args.auto && list.length === 1 ? list[0].name : undefined)
    if (!schema) return { directory }
    if (!list.some((s) => s.name === schema))
      throw new Error(tr('架构「{0}」不存在或当前账号没有使用权限。', schema))
    const catalog = await this.db.catalog(schema)
    return { directory, catalog }
  }
  async refresh() {
    // Failed transactions on PostgreSQL reject catalog queries until
    // rollback. A resumed page still needs the transaction controls.
    if (this.needsRollback && this.schema) return { ...this.schema, transaction: true, needsRollback: true }
    const catalog = await this.readInSession(() => this.db.catalog())
    if (canSwitchDatabase(this.p.engine)) {
      // Discovery is optional. A provider may permit access to the selected
      // database but deny listing other databases on the same endpoint.
      let directory: DatabaseDirectory | undefined = this.schema?.directory
      if (!this.tx) {
        try {
          directory = await this.db.directory()
        } catch (error) {
          if (this.disconnected || this.canceled || this.p.engine === 'postgres') throw error
          directory = { limited: true, databases: [catalog.database], schemaStats: [] }
        }
      }
      if (directory && hasSchemas(this.p.engine)) {
        const schemaStats = directory.schemaStats.filter((s) => s.name !== catalog.schema)
        const tables = catalog.tables.filter((t) => t.kind === 'table').length
        schemaStats.push({ name: catalog.schema, tables, views: catalog.tables.length - tables })
        schemaStats.sort((a, b) => a.name.localeCompare(b.name))
        directory = { ...directory, schemaStats }
      }
      catalog.directory = directory
    }
    return (this.schema = { ...catalog, transaction: this.tx })
  }
  private async readInSession<T>(query: () => Promise<T>) {
    try {
      return await query()
    } catch (error) {
      // PostgreSQL aborts a transaction on errors from generated queries
      // as well as SQL the user typed. Keep rollback accessible in either case.
      if (
        this.tx &&
        (['oracle', 'sqlserver', 'duckdb'].includes(this.p.engine) ||
          (isPg(this.p.engine) && /^[0-9A-Z]{5}$/.test((error as { code?: string })?.code ?? '')))
      )
        this.failedTx = true
      throw error
    }
  }
  async cancel() {
    this.canceled = true
    await this.db.cancel()
  }
  private table(name: string, definitionOnly = false): Table {
    const t = this.schema?.tables.find((t) => t.name === name)
    if (!t) throw new Error(tr('对象不存在，请刷新数据库结构'))
    if (t.columnError && !definitionOnly) throw new Error(columnProblem(t))
    if (t.materialized === 'unpopulated' && !definitionOnly) throw Error(tr('物化视图尚未填充'))
    return t
  }
  private assertWrite() {
    if (this.p.readOnly || queryOnly(this.p.engine)) throw new Error(tr('此连接为只读，不能写入数据'))
    if (this.failedTx) throw new Error(tr('当前事务已出错，请先回滚'))
  }
  private checkProduction(confirmedTarget?: string, table?: string) {
    if (productionTarget(this.p, table) !== confirmedTarget)
      throw Error(tr('生产环境目标未确认或已更改，本次未写入。请重新核对连接、数据库和架构。'))
  }
  private checkCanceled() {
    if (this.canceled) throw new Error(tr('操作已取消'))
  }
  async execute(args: ExecArgs) {
    if (
      this.db instanceof SearchDriver ||
      this.db instanceof NeoDriver ||
      this.db instanceof PrometheusDriver
    )
      throw new Error(tr('请使用此连接的专用浏览器，不支持 SQL。'))
    if (this.db instanceof RedisDriver) throw new Error(tr('Redis 请使用键浏览器，不支持 SQL。'))
    if (this.db instanceof MongoDriver) throw new Error(tr('MongoDB 请使用文档浏览器，不支持 SQL。'))
    this.canceled = false
    if (!args.sql?.trim() || args.sql.length > MAX_SQL) throw new Error(tr('SQL 为空或超过长度上限'))
    if (!Number.isSafeInteger(args.maxRows) || args.maxRows < 1 || args.maxRows > MAX_QUERY)
      throw new Error(tr('结果行数限制无效'))
    const statements = splitSql(args.sql, this.p.engine)
    if (!statements.length) throw new Error(tr('没有可执行的 SQL'))
    if (statements.length > 300) throw new Error(tr('一次最多运行 300 条语句。批量写入请使用导入工具。'))
    if (
      args.explain &&
      (statements.length !== 1 ||
        !['SELECT', 'DELETE', 'UPDATE', 'INSERT', 'MERGE'].includes(verb(statements[0])))
    )
      throw new Error(tr('请选择一条可以分析执行计划的语句'))
    const e = this.p.engine
    if (args.explain && (e === 'oracle' || e === 'sqlserver' || e === 'firebird') && !isRead(statements[0]))
      throw new Error(tr('请选择一条 SELECT 查询来分析执行计划'))
    for (const s of statements) {
      const cmd = verb(s)
      if (
        ['BEGIN', 'START', 'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'SAVEPOINT', 'RELEASE', 'XA'].includes(
          cmd,
        ) ||
        (cmd === 'SET' &&
          s.words.some((w) => ['AUTOCOMMIT', 'TRANSACTION', 'SEARCH_PATH', 'NAMES'].includes(w)))
      )
        throw new Error(tr('请使用工具栏中的事务或连接设置，保持会话状态一致'))
      if (
        (e === 'postgres' || e === 'duckdb') &&
        (((cmd === 'SET' || cmd === 'RESET') &&
          (s.words.includes('SCHEMA') ||
            s.words.includes('SEARCH_PATH') ||
            /"(?:schema|search_path)"/i.test(s.sql))) ||
          ((cmd === 'RESET' || cmd === 'DISCARD') && s.words[1] === 'ALL'))
      )
        throw new Error(tr('请从查询工具栏选择数据库或架构，避免更改当前会话的搜索路径。'))
      if (cmd === 'USE') throw new Error(tr('请在连接配置里切换数据库，保持事务和会话设置一致'))
      if (
        e === 'firebird' &&
        (['SET', 'EXECUTE', 'DECLARE'].includes(cmd) ||
          (['CREATE', 'RECREATE', 'ALTER'].includes(cmd) &&
            s.words
              .slice(1, 4)
              .some((w) => ['TRIGGER', 'PROCEDURE', 'FUNCTION', 'PACKAGE', 'DATABASE'].includes(w))))
      )
        throw Error(tr('请使用普通 Firebird SQL，事务由工具栏管理，暂不支持 PSQL 脚本。'))
      if (e === 'sqlserver') {
        // T-SQL allows statements to follow one another without a semicolon.
        // Keep transaction and result-count settings under driver control.
        if (
          s.words.some(
            (w) =>
              [
                'USE',
                'COMMIT',
                'ROLLBACK',
                'SAVE',
                'BEGIN',
                'IMPLICIT_TRANSACTIONS',
                'NOCOUNT',
                'FMTONLY',
                'PARSEONLY',
                'NOEXEC',
                'XACT_ABORT',
                'IDENTITY_INSERT',
                'ROWCOUNT',
              ].includes(w) || w.startsWith('SHOWPLAN_'),
          ) ||
          cmd === 'SET'
        )
          throw new Error(tr('请通过工具栏管理事务和连接设置，并使用分号或 GO 分隔 SQL Server 语句。'))
        if (
          cmd === 'SELECT' &&
          s.words.some((w) =>
            [
              'DELETE',
              'INSERT',
              'UPDATE',
              'MERGE',
              'DROP',
              'ALTER',
              'CREATE',
              'TRUNCATE',
              'EXEC',
              'EXECUTE',
              'SET',
            ].includes(w),
          )
        )
          throw new Error(tr('请使用分号或独占一行的 GO 分隔 SQL Server 语句。'))
      }
      if (e === 'oracle') {
        if ((cmd === 'ALTER' && s.words[1] === 'SESSION') || (cmd === 'SET' && s.words[1] === 'ROLE'))
          throw new Error(tr('请在连接设置中选择 Oracle 架构，保留当前会话格式。'))
        if (
          cmd === 'DECLARE' ||
          cmd === 'CALL' ||
          (cmd === 'CREATE' &&
            s.words
              .slice(1, 6)
              .some((w) => ['PROCEDURE', 'PACKAGE', 'FUNCTION', 'TRIGGER', 'TYPE'].includes(w)))
        )
          throw new Error(tr('当前仅支持 Oracle SQL，不支持 PL/SQL 脚本。'))
        if (this.tx && !['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(cmd))
          throw new Error(tr('此操作可能隐式提交事务，请先提交或回滚'))
      }
      if (this.p.engine === 'cockroachdb') {
        const sessionChange =
          cmd === 'SET' &&
          (this.tx ||
            /\b(?:database|schema|search_path|autocommit_before_ddl|strict_ddl_atomicity)\b/i.test(s.sql))
        if (sessionChange || cmd === 'RESET' || cmd === 'DISCARD')
          throw new Error(tr('此设置会影响 CockroachDB 事务或当前数据库，请使用连接设置。'))
      }
      if ((this.p.readOnly || queryOnly(this.p.engine)) && !isRead(s))
        throw new Error(tr('此连接为只读，仅支持查询'))
      if (this.failedTx) throw new Error(tr('当前事务已出错，请先回滚'))
      if (
        this.tx &&
        isMysql(this.p.engine) &&
        ![
          'SELECT',
          'UPDATE',
          'INSERT',
          'DELETE',
          'REPLACE',
          'EXPLAIN',
          'SHOW',
          'DESC',
          'DESCRIBE',
          'VALUES',
        ].includes(cmd)
      )
        throw new Error(tr('此操作可能隐式提交事务，请先提交或回滚'))
      if (!args.explain && warning(s, this.p.env === 'prod')) {
        if (!args.approved) throw new Error(tr('请确认高风险语句后再执行'))
        this.checkProduction(args.confirmedTarget, args.object)
      }
    }
    const prepared = statements.map((s) => bindStatement(this.p.engine, s, args.parameters))
    const reply: QueryReply = { results: [], transaction: this.tx, schemaChanged: false }
    const prefix = args.explain ? explainPrefix[this.p.engine] : ''
    let bytes = 0
    for (const [i, s] of statements.entries()) {
      const sql = prefix + s.sql
      const start = performance.now()
      try {
        this.checkCanceled()
        if (this.db instanceof PgDriver || this.db instanceof DuckDriver) {
          await this.db.prepareStatement()
          this.checkCanceled()
        }
        const res =
          args.explain &&
          (this.db instanceof SqlServerDriver ||
            this.db instanceof OracleDriver ||
            this.db instanceof FirebirdDriver)
            ? await this.db.explain(prepared[i].sql, prepared[i].values)
            : await this.db.query(
                prefix + prepared[i].sql,
                prepared[i].values,
                args.explain ? 5000 : args.maxRows,
              )
        this.checkCanceled()
        if (isDDL(s) && !args.explain) reply.schemaChanged = true
        bytes += res.rows.reduce((n, r) => n + rowCost(r), 0)
        if (bytes > MAX_BYTES && reply.results.length)
          throw new Error(tr('多个结果集的总大小超过 24 MB，后续语句未执行。请减少查询行数。'))
        reply.results.push({ ...res, sql, explained: args.explain, duration: elapsed(start) })
      } catch (err) {
        // A deadlock or ON CONFLICT ROLLBACK can end a manual transaction
        // inside the engine. Never continue in autocommit after a failed write.
        if (this.tx) this.failedTx = true
        const pos = Number((err as { position?: string })?.position)
        reply.results.push({
          ...EMPTY(),
          sql,
          error: errorText(err),
          duration: elapsed(start),
          position: s.from + (pos > 0 && !s.params.length ? Math.max(0, pos - prefix.length - 1) : 0),
        })
        break
      }
    }
    return reply
  }
  async transaction(action: TxOp, confirmedTarget?: string) {
    if (action === 'begin') {
      if (this.tx) throw new Error(tr('事务已开启'))
      this.assertWrite()
      await this.db.transaction(action)
      this.tx = true
    } else {
      if (!this.tx) throw new Error(tr('没有正在进行的事务'))
      if (action === 'commit' && this.failedTx) throw new Error(tr('事务发生过错误，请回滚后重试'))
      if (action === 'commit') this.checkProduction(confirmedTarget)
      try {
        if (action !== 'rollback' || !(this.db instanceof SqliteDriver) || this.db.inTransaction)
          await this.db.transaction(action)
      } catch (error) {
        // A deferred constraint can fail on COMMIT. SQLite may keep
        // the transaction, while PostgreSQL may already be in autocommit.
        // Pin the UI to recovery until rollback succeeds or it disconnects.
        this.failedTx = true
        throw new Error(errorText(error) + tr('。事务未正常结束，请先回滚并核对数据。'))
      }
      this.tx = false
      this.failedTx = false
    }
    return this.tx
  }
  private async atomic<T>(work: () => Promise<T>) {
    this.assertWrite()
    this.canceled = false
    const nested = this.tx
    // DuckDB has no savepoints. An unsuccessful batch in a manual transaction
    // must block every further operation except rolling the whole transaction back.
    if (nested && this.p.engine === 'duckdb') {
      try {
        const result = await work()
        this.checkCanceled()
        return result
      } catch (error) {
        this.failedTx = true
        throw new Error(errorText(error) + tr('。请回滚当前 DuckDB 事务。'))
      }
    }
    await this.db.transaction(nested ? 'save' : 'begin')
    try {
      const result = await work()
      this.checkCanceled()
      await this.db.transaction(nested ? 'release' : 'commit')
      return result
    } catch (err) {
      try {
        await this.db.transaction(nested ? 'rollbackTo' : 'rollback')
        if (nested) await this.db.transaction('release')
      } catch {
        this.failedTx = nested
        throw new Error(errorText(err) + tr('。回滚失败，请断开连接并核对数据。'))
      }
      throw err
    }
  }
  async ddl(name: string) {
    return this.db.ddl(this.table(name, true))
  }
  private async findValue(args: Params<'findValue'>) {
    if (this.tx) throw new Error(tr('请先结束当前事务再跨表查找。'))
    const table = this.table(args.table)
    const fields = valueFields(table, args.column)
    if (!fields.length) throw new Error(tr('找不到可检索字段，二进制字段不参与搜索。'))
    const names = [
      ...new Set([...fields, ...table.columns.filter((c) => c.pk && !isBinary(c.type))].map((c) => c.name)),
    ]
    const scope = { table: table.name, ...valueScope(args.text, args.column), size: 11 }
    const query = pageSql(this.p.engine, table, scope)
    const grid = await this.db.query(query.sample(names), query.params, 11)
    return summarizeMatches(grid, table, names, args.text)
  }
  async browse(args: Params<'browse'>) {
    const table = this.table(args.table)
    const start = performance.now()
    const query = pageSql(this.p.engine, table, args)
    const count = Number((await this.db.query(query.count, query.params)).rows[0][0])
    const grid = await this.db.query(query.sql, query.params, args.size)
    if (grid.more) throw new Error(tr('本页数据过大，请减小每页行数'))
    grid.fields = table.columns.map((c, i) => ({
      name: c.name,
      type: c.type,
      binary: !!grid.fields[i]?.binary || isBinary(c.type),
    }))
    return {
      ...grid,
      editLayout: editLayout(table),
      count,
      sql: pageSql(this.p.engine, table, args, true).sql,
      duration: elapsed(start),
    }
  }
  private editTable(name: string, layout?: string) {
    const table = this.table(name)
    if (layout !== undefined && editLayout(table) !== layout)
      throw new Error(tr('表结构已变化，无法继续处理原来的暂存记录。'))
    return table
  }
  private async reviewRows(args: Params<'reviewRows'>) {
    const table = this.editTable(args.table, args.layout)
    const pk = table.columns.flatMap((c, i) => (c.pk ? [i] : []))
    const width = reviewGroupSize(pk.length)
    const ids = args.keys.map((key) => JSON.stringify(key.map(([, v]) => v)))
    if (new Set(ids).size !== ids.length) throw Error(tr('请勿重复核对同一主键。'))
    const result: (Cell[] | null)[] = []
    let bytes = 0
    for (let start = 0; start < args.keys.length; start += width) {
      this.checkCanceled()
      const keys = args.keys.slice(start, start + width)
      const { sql, params } = reviewRowsSql(this.p.engine, table, keys)
      const grid = await this.readInSession(() => this.db.query(sql, params, keys.length + 1))
      if (grid.more) throw Error(tr('核对结果过大，请逐行核对。'))
      const order = ids.slice(start, start + width)
      const needed = new Set(order)
      const rows = new Map<string, Cell[]>()
      // Servers may reorder rows or match different keys via collation and
      // implicit casts. Never replace a baseline with an inexact match.
      for (const row of grid.rows) {
        const identity = JSON.stringify(pk.map((i) => row[i]))
        if (row.length !== table.columns.length || !needed.has(identity))
          throw Error(tr('返回的主键与原值不同，无法合并。'))
        if (rows.has(identity)) throw Error(tr('主键未能定位到唯一记录，无法合并。'))
        bytes += rowCost(row)
        if (bytes > MAX_BYTES) throw Error(tr('核对结果过大，请逐行核对。'))
        rows.set(identity, row)
      }
      for (const id of order) result.push(rows.get(id) ?? null)
    }
    return result
  }
  async apply(args: Params<'apply'>) {
    this.assertWrite()
    this.checkProduction(args.confirmedTarget, args.table)
    const table = this.editTable(args.table, args.layout)
    if (table.transactional === false) throw new Error(tr('目标表不支持事务，无法安全提交表格变更'))
    if (!args.changes.length || args.changes.length > 1000) throw new Error(tr('每次可提交 1 至 1000 条变更'))
    return this.atomic(async () => {
      for (const [i, change] of args.changes.entries()) {
        this.checkCanceled()
        try {
          const { sql, params } = changeSql(this.p.engine, table, change)
          const result = await this.db.query(sql, params)
          if (result.warningCount)
            throw new Error(tr('数据库报告写入警告，已停止以避免数据截断。请检查字段定义。'))
          if (result.affected !== 1) {
            if (change.action !== 'insert' && result.affected === 0)
              throw new ChangeError(tr('第 {0} 项没有匹配到原始记录，可能已被修改或删除。', i + 1), i, true)
            throw new ChangeError(tr('第 {0} 项影响的记录数异常，已停止写入。', i + 1), i)
          }
        } catch (error) {
          if (error instanceof ChangeError) throw error
          throw new ChangeError(tr('第 {0} 项写入失败。{1}', i + 1, errorText(error)), i)
        }
      }
      return args.changes.length
    })
  }
  private readSql(tableName: string, columns: string[], view?: Browse, local = false) {
    if (this.failedTx) throw new Error(tr('请先回滚当前事务'))
    const table = this.table(tableName)
    for (const name of columns)
      if (isBinary(findColumn(table, name).type)) throw new Error(tr('请排除二进制字段 ') + name)
    const plan = pageSql(this.p.engine, table, {
      table: tableName,
      offset: 0,
      size: 1,
      filters: view?.filters ?? [],
      sort: view?.sort,
      search: view?.search ?? '',
    })
    return { sql: plan.all(columns, local), params: plan.params }
  }
  async startRead({ table, columns, view }: { table: string; columns: string[]; view?: Browse }) {
    if (this.reader) throw new Error(tr('已有读取任务'))
    const { sql, params } = this.readSql(table, columns, view)
    this.reader = this.db.stream(sql, params)
  }
  async readNext() {
    if (!this.reader) return []
    const rows: Cell[][] = []
    let bytes = 0
    try {
      while (bytes < 2 * 1024 * 1024 && rows.length < 1000) {
        const r = await this.reader.next()
        if (r.done) {
          this.reader = undefined
          break
        }
        if (r.value.some((v) => v instanceof Uint8Array))
          throw new Error(tr('结果含二进制值，请排除该列或将其转成文本。'))
        const data = r.value.map(cell)
        const size =
          (this.db instanceof MongoDriver || this.db instanceof SearchDriver) && typeof data[0] === 'string'
            ? Buffer.byteLength(data[0])
            : rowCost(data)
        if (size > MAX_BYTES) throw new Error(tr('单行超过 24 MB，请排除超大列'))
        rows.push(data)
        bytes += size
      }
      return rows
    } catch (err) {
      if (this.tx && (isPg(this.p.engine) || ['duckdb', 'oracle', 'sqlserver'].includes(this.p.engine)))
        this.failedTx = true
      await this.stopRead()
      throw err
    }
  }
  async stopRead() {
    const reader = this.reader
    this.reader = undefined
    await reader?.return(undefined)
  }
  async importRows(args: Params<'import'>) {
    const { rows } = args
    if (rows.length < 1 || rows.length > MAX_BATCH) throw new Error(tr('一次可导入 1 至 {0} 行', MAX_BATCH))
    return this.writeRows(args, async (n) => (n ? [] : rows))
  }
  async receive(args: Transfer, pull: PullRows) {
    const direct = args.source === args.target
    const columns = args.mapping.map((pair) => pair.to)
    const local = direct
      ? this.readSql(
          args.table,
          args.mapping.map((pair) => pair.from),
          args.sourceView,
          true,
        )
      : undefined
    return this.writeRows(
      { table: args.destination, columns, create: args.create, confirmedTarget: args.confirmedTarget },
      pull,
      args,
      local,
    )
  }
  private async writeRows(
    args: Pick<Params<'import'>, 'table' | 'columns' | 'create' | 'confirmedTarget'>,
    pull: PullRows,
    transfer?: Pick<Transfer, 'limit' | 'expected'>,
    local?: { sql: string; params: Cell[] },
  ) {
    this.assertWrite()
    this.checkProduction(args.confirmedTarget, args.table)
    const e = this.p.engine
    const { columns, create } = args
    const scope = objectScope(this.p, this.schema)
    const table = create ? undefined : this.table(args.table)
    if (table?.transactional === false) throw new Error(tr('目标表不支持事务，无法安全导入'))
    if ((table && table.kind !== 'table') || !columns.length || new Set(columns).size !== columns.length)
      throw new Error(tr('请选择有效的目标表和字段'))
    if (create) {
      if (this.schema?.tables.some((t) => t.name === args.table))
        throw new Error(tr('目标对象已存在，请更换表名'))
      if (create.length !== columns.length || create.some((c, i) => c.name !== columns[i]))
        throw new Error(tr('新表结构和导入列不匹配'))
      if (this.tx && e === 'firebird') throw new Error(tr('创建新表前请先提交或回滚当前事务。'))
      if (this.tx && implicitDdl(e)) throw new Error(tr('新建表会隐式提交事务，请先提交或回滚'))
      copySql(e, args.table, create, scope)
    }
    if (table)
      for (const name of columns) {
        const c = findColumn(table, name)
        if (c.generated || (e === 'sqlserver' && c.auto) || isBinary(c.type))
          throw new Error(tr('不能导入 {0} 列', name))
      }
    const types = create ? create.map((c) => c.type) : columns.map((n) => findColumn(table!, n).type)
    const batchSize = Math.max(1, Math.min(250, Math.floor(900 / columns.length)))
    // MySQL and Oracle implicitly commit CREATE TABLE. Load a private staging table
    // first and publish it with RENAME only after the data has committed.
    const staging = !!create && implicitDdl(e)
    // Firebird cannot see a new table in prepared statements until DDL
    // commits. Never drop a published table on failure. Another connection
    // could have written to it between creation and rollback.
    const separateCreate = !!create && e === 'firebird'
    const destination = staging
      ? 'dbsail_load_' + randomBytes(e === 'oracle' ? 9 : 12).toString('hex')
      : args.table
    const prefix = `INSERT INTO ${tableName(e, destination, scope)} (${columns.map((n) => quote(e, n)).join(', ')}) `
    const write = () =>
      this.atomic(async () => {
        if (create && !staging && !separateCreate) await this.db.query(copySql(e, destination, create, scope))
        const checkWarning = (n?: number) => {
          if (n)
            throw new Error(
              tr('数据库报告 ') + n + tr(' 条写入警告，已停止以避免数据丢失。请核对字段类型和长度。'),
            )
        }
        let tally = 0
        if (local) {
          const r = await this.db.query(prefix + limitSelect(e, local.sql, transfer!.limit + 1), local.params)
          checkWarning(r.warningCount)
          tally = r.affected
          await pull(tally)
        } else {
          while (true) {
            this.checkCanceled()
            const rows = await pull(tally)
            if (!rows.length) break
            if (transfer && tally + rows.length > transfer.limit) throw new Error(tr('来源行数超过传输上限'))
            for (let start = 0; start < rows.length; start += batchSize) {
              this.checkCanceled()
              const slice = rows.slice(start, start + batchSize)
              if (slice.some((row) => row.length !== columns.length)) throw new Error(tr('列数与数据不匹配'))
              try {
                const r = await this.db.insertMany(prefix, slice, types)
                checkWarning(r.warningCount)
                if (r.affected !== slice.length)
                  throw new Error(tr('实际写入 {0} 行，与预期不符', r.affected))
                tally += r.affected
              } catch (err) {
                throw new Error(tr('第 {0}–{1} 行：{2}', tally + 1, tally + slice.length, errorText(err)))
              }
            }
          }
        }
        if (transfer) {
          if (!tally) throw new Error(tr('来源表没有数据'))
          if (tally > transfer.limit || (transfer.expected !== undefined && tally !== transfer.expected))
            throw new Error(tr('来源行数与预览不同或超出上限，已停止传输。请刷新后重试。'))
        }
        return tally
      })
    if (create && separateCreate) {
      this.checkCanceled()
      await this.db.query(copySql(e, destination, create, scope))
      try {
        return await write()
      } catch (error) {
        throw new Error(tr('Firebird 已创建表 {0}，请检查该表后重试。{1}', destination, errorText(error)))
      }
    }
    if (!create || !staging) return write()
    await this.db.query(copySql(e, destination, create, scope))
    try {
      const count = await write()
      this.checkCanceled()
      await this.db.query(
        e === 'oracle'
          ? 'ALTER TABLE ' + quote(e, destination) + ' RENAME TO ' + quote(e, args.table)
          : 'RENAME TABLE ' + quote(e, destination) + ' TO ' + quote(e, args.table),
      )
      return count
    } catch (error) {
      try {
        await this.db.query('DROP TABLE ' + quote(e, destination) + (e === 'oracle' ? ' PURGE' : ''))
      } catch {
        throw new Error(errorText(error) + tr('。请检查中间表 ') + destination)
      }
      throw error
    }
  }
  async dispatch(method: string, args: any, pull: PullRows, report: (done: number, total: number) => void) {
    if (method === 'metricQuery' || method === 'metricLabels') {
      if (!(this.db instanceof PrometheusDriver)) throw Error(tr('请先连接 Prometheus'))
      return method === 'metricQuery' ? this.db.metrics(args) : this.db.labels(args)
    }
    if (method === 'graphQuery') {
      if (!(this.db instanceof NeoDriver)) throw new Error(tr('请先连接 Neo4j'))
      return this.db.graph(args)
    }
    if (method === 'indexSearch' || method === 'indexSchema' || method === 'startIndexRead') {
      if (!(this.db instanceof SearchDriver)) throw new Error(tr('请先连接 Elasticsearch 或 OpenSearch'))
      if (method === 'indexSchema') return this.db.mapping(args.index)
      if (method === 'indexSearch') return this.db.search(args)
      if (this.reader) throw new Error(tr('已有读取任务'))
      this.reader = this.db.documents(args)
      return
    }
    if (
      method === 'mongoFind' ||
      method === 'mongoIndexes' ||
      method === 'mongoCount' ||
      method === 'startMongoRead'
    ) {
      if (!(this.db instanceof MongoDriver)) throw new Error(tr('请先连接 MongoDB'))
      if (method === 'mongoFind') return this.db.find(args)
      if (method === 'mongoCount') return this.db.count(args)
      if (method === 'mongoIndexes') return this.db.indexes(args.collection)
      if (this.reader) throw new Error(tr('已有读取任务'))
      this.reader = this.db.documents(args)
      return
    }
    if (method === 'redisScan' || method === 'redisRead') {
      if (!(this.db instanceof RedisDriver)) throw new Error(tr('请先连接 Redis'))
      return method === 'redisScan' ? this.db.scan(args) : this.db.read(args)
    }
    if (method === 'pgBrowse' || method === 'openCatalog')
      return this.browseCatalog(args, method === 'openCatalog')
    if (method === 'canRelease') {
      if (!canSwitchDatabase(this.p.engine)) throw new Error(tr('请选择目标数据库'))
      if (this.tx) throw new Error(tr('请先提交或回滚当前事务。'))
      if (this.reader) throw new Error(tr('当前连接正在执行操作，请稍候'))
      return
    }
    if (method === 'activateTarget') {
      if (
        !canSwitchDatabase(this.p.engine) ||
        this.p.schema ||
        args.database !== this.p.database ||
        hasSchemas(this.p.engine) !== !!args.schema
      )
        throw new Error(tr('请选择目标数据库'))
      if (this.db instanceof PgDriver) await this.db.checkDatabaseAccess()
      if (
        this.db instanceof PgDriver ||
        this.db instanceof OracleDriver ||
        this.db instanceof SqlServerDriver ||
        this.db instanceof DuckDriver
      )
        await this.db.useSchema(args.schema)
      this.p.id = args.id
      this.p.name = args.name
      return this.refresh()
    }
    if (this.db instanceof MyDriver) {
      const targets = new Set<string>()
      if (['ddl', 'browse', 'findValue', 'reviewRows', 'apply', 'startRead', 'describe'].includes(method))
        targets.add(args.table)
      if (method === 'execute' && args.object) targets.add(args.object)
      if (method === 'receive' && args.source === args.target) targets.add(args.table)
      if (['import', 'receiveImport', 'receive'].includes(method) && !args.create)
        targets.add(method === 'receive' ? args.destination : args.table)
      for (const name of targets) await this.db.checkTable(this.table(name, method === 'ddl'))
    }
    if (this.needsRollback && !['catalog', 'transaction', 'stopRead'].includes(method))
      throw new Error(tr('当前事务已出错，请先回滚'))
    switch (method) {
      case 'connect':
        return this.connect()
      case 'test':
        return this.test()
      case 'probe':
        return this.db.probe()
      case 'createDuckFile':
        if (!(this.db instanceof DuckDriver)) throw new Error(tr('需要 DuckDB 文件'))
        return this.db.createFile()
      case 'catalog':
        return this.refresh()
      case 'execute':
        return this.execute(args)
      case 'transaction':
        return this.transaction(args.action, args.confirmedTarget)
      case 'findValue':
        return this.findValue(args)
      case 'browse':
        return this.readInSession(() => this.browse(args))
      case 'viewUsage':
        if (!(this.db instanceof SqliteDriver)) throw Error(tr('不支持的操作'))
        this.table(args.table, true)
        return this.readInSession(() => viewEvidence(this.db, this.p.database, 'main', args.table))
      case 'ddl':
        return this.readInSession(() => this.ddl(args.table))
      case 'reviewRows':
        return this.reviewRows(args)
      case 'apply':
        return this.apply(args)
      case 'restore':
        if (this.db instanceof DuckDriver)
          return this.db.copyFile(args.path, args.maxBytes, (done, total) => {
            this.checkCanceled()
            report(done, total)
          })
        if (!(this.db instanceof SqliteDriver)) throw new Error(tr('仅支持本地文件数据库'))
        await this.db.open()
        return this.db.backup(args.path, args.maxBytes, () => {})
      case 'checkDump':
        if (this.tx) throw new Error(tr('备份前请先提交或回滚当前事务'))
        return
      case 'backup':
        if (!(this.db instanceof SqliteDriver)) throw new Error(tr('仅支持备份 SQLite 数据库'))
        if (this.tx) throw new Error(tr('备份前请先提交或回滚当前事务'))
        this.canceled = false
        return this.db.backup(args.path, args.maxBytes, (done, total) => {
          this.checkCanceled()
          report(done, total)
        })
      case 'compareRows':
        return compareTables(args.left, args.right, pull)
      case 'describe':
        return this.table(args.table)
      case 'startRead':
        return this.startRead(args)
      case 'readNext':
        return this.readNext()
      case 'stopRead':
        return this.stopRead()
      case 'receiveImport':
        if (this.tx) throw new Error(tr('请先结束手动事务再使用分批导入。'))
        return this.writeRows(args, pull, { limit: args.expected, expected: args.expected })
      case 'receive':
        return this.receive(args, pull)
      case 'import':
        return this.importRows(args)
      default:
        throw new Error(tr('不支持的数据库操作'))
    }
  }
}
