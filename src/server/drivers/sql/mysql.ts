import { tr } from '../../../shared/i18n'
import mysql, { type Connection, type ConnectionOptions, type FieldPacket } from 'mysql2'
import { engineNames, isOceanBase, type Cell, type Table } from '../../../shared/model'
import { isVector, tableName } from '../../../shared/sql/statements'
import { Driver, EMPTY, col, collector, obj } from '../base'

const typeNames: Record<number, string> = {
  0: 'DECIMAL',
  1: 'TINYINT',
  2: 'SMALLINT',
  3: 'INT',
  4: 'FLOAT',
  5: 'DOUBLE',
  6: 'NULL',
  7: 'TIMESTAMP',
  8: 'BIGINT',
  9: 'MEDIUMINT',
  10: 'DATE',
  11: 'TIME',
  12: 'DATETIME',
  13: 'YEAR',
  15: 'VARCHAR',
  16: 'BIT',
  245: 'JSON',
  246: 'DECIMAL',
  247: 'ENUM',
  248: 'SET',
  249: 'TINYBLOB',
  250: 'MEDIUMBLOB',
  251: 'LONGBLOB',
  252: 'BLOB',
  253: 'VARCHAR',
  254: 'CHAR',
  255: 'GEOMETRY',
}
export class MyDriver extends Driver {
  private db!: Connection
  private broken = false
  get disconnected() {
    return this.broken
  }
  private connectionId = ''
  private vectorColumns = new Map<string, string>()
  private async options(test = false): Promise<ConnectionOptions> {
    const p = this.profile
    return {
      host: p.host,
      stream: await this.tunnel?.stream(),
      port: p.port,
      user: p.user,
      password: this.password,
      database: test ? undefined : p.database,
      charset: 'utf8mb4',
      ssl: p.tls ? { rejectUnauthorized: true, verifyIdentity: true, ca: p.ca || undefined } : undefined,
      serverPublicKey: p.serverKey || undefined,
      rowsAsArray: true,
      multipleStatements: false,
      connectTimeout: 10000,
      flags: ['-LOCAL_FILES'],
      supportBigNumbers: true,
      dateStrings: true,
      jsonStrings: true,
      enableKeepAlive: true,
      maxPreparedStatements: 128,
    }
  }
  async open(testOnly = false) {
    this.db = mysql.createConnection(await this.options(testOnly && !this.profile.database))
    const session = this.db
    const lost = () => {
      if (this.db === session) this.broken = true
    }
    session.on('error', lost)
    session.on('end', lost)
    await this.db.promise().connect()
    // Distributed servers can report a different connection ID from the
    // 32-bit handshake field. Use the SQL session ID for cancellation.
    this.connectionId = String(
      this.profile.engine === 'tidb' || isOceanBase(this.profile.engine)
        ? await this.scalar('SELECT CONNECTION_ID()')
        : this.db.threadId,
    )
    // TiDB treats TRANSACTION READ ONLY as a no-op (or rejects it).
    // Session still validates read-only statements before dispatch.
    if (this.profile.readOnly && this.profile.engine !== 'tidb')
      await this.query('SET SESSION TRANSACTION READ ONLY')
  }
  async close() {
    this.db?.destroy()
  }
  async cancel() {
    if (!/^[1-9]\d*$/.test(this.connectionId) || this.broken) return
    const killer = mysql.createConnection(await this.options(true))
    killer.on('error', () => {})
    try {
      await killer.promise().query('KILL QUERY ' + this.connectionId)
    } finally {
      killer.destroy()
    }
  }
  async *stream(sql: string, params: Cell[]) {
    if (this.broken) throw new Error(tr('连接已断开，请重新连接'))
    const command = params.length ? this.db.execute(sql, params) : this.db.query(sql)
    const stream = command.stream({ highWaterMark: 24 })
    try {
      for await (const row of stream) if (Array.isArray(row)) yield row
    } finally {
      // mysql2 pauses the connection when its high-water mark is reached.
      // Returning early must allow it to drain any pending row packets.
      if (!stream.destroyed) stream.destroy()
      this.db.resume()
    }
  }
  async query(sql: string, params: Cell[] = [], max = 10000) {
    if (this.broken) throw new Error(tr('连接已断开，请重新连接'))
    const grid = EMPTY()
    const add = collector(grid, max)
    // Use prepared statements for values including dates and exact decimals.
    // Streaming keeps arbitrary SQL bounded without adding a LIMIT to user SQL.
    const command = params.length ? this.db.execute(sql, params) : this.db.query(sql)
    await new Promise<void>((resolve, reject) => {
      let failed = false
      command.on('fields', (fields: FieldPacket[], index: number) => {
        if (!fields || index > 0) return
        grid.fields = fields.map((f) => {
          const id = f.columnType ?? f.type ?? 0
          const isText = id >= 249 && id <= 252 && f.characterSet !== 63
          const origin =
            f.schema === this.profile.database && f.orgTable && f.orgName
              ? { table: f.orgTable, column: f.orgName, alias: f.table }
              : undefined
          // The MySQL protocol reports a VECTOR as CHAR, with a rounded text value.
          const vector = origin && this.vectorColumns.get(origin.table + '\0' + origin.column)
          if (vector)
            grid.notice = tr('直接查询的向量分量可能已被数据库舍入。请打开数据表浏览或导出完整精度。')
          return { name: f.name, type: vector ?? (isText ? 'TEXT' : (typeNames[id] ?? 'TEXT')), origin }
        })
      })
      command.on('result', (row: unknown, index: number) => {
        if (failed || index > 0 || grid.more) return
        try {
          if (Array.isArray(row)) add(row)
          else if (row && typeof row === 'object' && 'affectedRows' in row) {
            grid.affected = Number(row.affectedRows)
            if ('warningStatus' in row) grid.warningCount = Number(row.warningStatus)
          }
        } catch (e) {
          failed = true
          reject(e)
        }
      })
      command.once('error', (error: Error & { fatal?: boolean }) => {
        if (error.fatal) this.broken = true
        reject(error)
      })
      command.once('end', () => resolve())
    })
    if (this.profile.engine === 'tidb' && grid.warningCount && params.length) {
      // TiDB reports skipped plan caching for large VALUES lists and CONVERT
      // as a write warning. Only discount diagnostics we can account for.
      const warnings = (await this.query('SHOW WARNINGS', [], 64)).rows
      for (const [, code, message] of warnings)
        if (Number(code) === 1105 && /^skip prepared plan-cache:/i.test(String(message))) grid.warningCount--
    }
    return grid
  }
  async directory() {
    try {
      const databases = (await this.rows('SHOW DATABASES')).map((row) => String(row[0]))
      return { databases, schemaStats: [] }
    } catch (error) {
      if (!this.profile.database || ![1044, 1142, 1227].includes((error as { errno?: number }).errno ?? 0))
        throw error
      return { databases: [this.profile.database], schemaStats: [], limited: true }
    }
  }
  private async versionLabel() {
    const version = String(await this.scalar('SELECT VERSION()'))
    const engine = this.profile.engine
    const label = isOceanBase(engine)
      ? engineNames[engine] + ' ' + version.replace(/^.*-OceanBase(?:_CE| seekdb)?-v/i, '')
      : engine === 'tidb'
        ? 'TiDB ' + version.replace(/^.*-TiDB-/i, '')
        : /mariadb|tidb|oceanbase/i.test(version)
          ? version
          : 'MySQL ' + version
    return label
  }
  async probe() {
    return { version: await this.versionLabel(), databases: (await this.directory()).databases, schemas: [] }
  }
  private async currentDatabase() {
    const current = String(await this.scalar('SELECT DATABASE()'))
    if (
      current !== this.profile.database &&
      !(
        current.toLowerCase() === this.profile.database.toLowerCase() &&
        Number(await this.scalar('SELECT @@lower_case_table_names'))
      )
    )
      throw new Error(tr('当前会话的数据库已改变，请断开并重新连接，再核对查询目标。'))
    return this.profile.database
  }

  // In MySQL and MariaDB even db.table can resolve to a session-local
  // temporary table. Check the resolved object, not information_schema.
  async checkTable(t: Table) {
    const name = tableName(this.profile.engine, t.name, this.profile.database)
    let ddl: string
    try {
      ddl = String((await this.rows('SHOW CREATE TABLE ' + name))[0]?.[1] ?? '')
    } catch (e) {
      // A real view may be readable without SHOW VIEW. Session temporary
      // tables do not require SHOW VIEW, including when hiding a view.
      if (t.kind === 'view' && (e as { errno?: number }).errno === 1142) return
      throw e
    }
    if (!ddl || /^CREATE\s+(?:LOCAL\s+)?TEMPORARY\s+TABLE\b/i.test(ddl))
      throw new Error(tr('同名临时表遮挡了 {0}，已停止操作。请先处理临时表，或结束事务并重新连接。', name))
  }

  async catalog(database = this.profile.database) {
    await this.currentDatabase()
    const defs = new Map<string, Table>()
    const tables = await this.rows(
      `SELECT t.TABLE_NAME,t.TABLE_TYPE,t.TABLE_COMMENT,e.TRANSACTIONS
      FROM information_schema.TABLES t LEFT JOIN information_schema.ENGINES e ON t.ENGINE=e.ENGINE
      WHERE t.TABLE_SCHEMA=? ORDER BY t.TABLE_TYPE,t.TABLE_NAME`,
      [database],
    )
    for (const [name, kind, comment, transactions] of tables) {
      const table = obj(String(name), String(kind).includes('VIEW') ? 'view' : 'table', String(comment || ''))
      table.schema = database
      table.transactional = transactions === 'YES'
      defs.set(table.name, table)
    }
    const columns = await this.rows(
      `SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,COLUMN_KEY,EXTRA,COLUMN_COMMENT
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? ORDER BY TABLE_NAME,ORDINAL_POSITION`,
      [database],
    )
    const active = database === this.profile.database
    if (active) this.vectorColumns.clear()
    for (const [name, n, type, nullable, d, pk, extra, comment] of columns) {
      if (active && isVector(this.profile.engine, String(type)))
        this.vectorColumns.set(String(name) + '\0' + String(n), String(type))
      defs.get(String(name))?.columns.push(
        col(String(n), String(type), {
          nullable: nullable === 'YES',
          pk: pk === 'PRI',
          default: d === null ? null : String(d),
          auto: /auto_increment/i.test(String(extra)),
          generated: /(virtual|stored|persistent) generated/i.test(String(extra)),
          comment: String(comment || ''),
        }),
      )
    }
    // An invalid view can still be listed in TABLES while COLUMNS has
    // no rows. Avoid presenting it as a usable view with zero fields.
    for (const t of defs.values()) if (t.kind === 'view' && !t.columns.length) t.columnError = true
    const refs = await this.rows(
      `SELECT TABLE_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME,CONSTRAINT_NAME
      FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=? AND REFERENCED_TABLE_SCHEMA=TABLE_SCHEMA AND REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION`,
      [database],
    )
    for (const [t, c, r, target, k] of refs)
      defs
        .get(String(t))
        ?.refs.push({ column: String(c), table: String(r), target: String(target), name: String(k) })
    const indexes = await this.rows(
      `SELECT TABLE_NAME,INDEX_NAME,COLUMN_NAME,NON_UNIQUE
      FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=? ORDER BY TABLE_NAME,INDEX_NAME,SEQ_IN_INDEX`,
      [database],
    )
    for (const [t, n, c, nonUnique] of indexes) {
      const tab = defs.get(String(t))
      if (!tab) continue
      let index = tab.indexes.find((i) => i.name === n)
      if (!index) {
        index = { name: String(n), columns: [], unique: Number(nonUnique) === 0, primary: n === 'PRIMARY' }
        tab.indexes.push(index)
      }
      index.columns.push(String(c ?? tr('(表达式)')))
    }
    return { version: await this.versionLabel(), database, schema: database, tables: [...defs.values()] }
  }
  async ddl(t: Table) {
    return (
      String(
        (
          await this.rows(
            'SHOW CREATE TABLE ' + tableName(this.profile.engine, t.name, this.profile.database),
          )
        )[0][1],
      ) + ';'
    )
  }
}
