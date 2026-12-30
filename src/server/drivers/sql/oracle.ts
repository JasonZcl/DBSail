import { tr } from '../../../shared/i18n'
import { tableDefinition } from '../definition'
import { randomBytes } from 'node:crypto'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import type { Connection, Lob } from 'oracledb'
import { MAX_BYTES, type Cell, type Grid, type Table } from '../../../shared/model'
import { columnValue, isBinary } from '../../../shared/sql/statements'
import { col, collector, Driver, EMPTY, obj, type TransactionOp } from '../base'

const parameter = (value: Cell) => (typeof value === 'boolean' ? Number(value) : value)

// Keep the exact decimal text for non-integral and large NUMBERs. Returning
// small integer values as numbers keeps the other drivers' grid semantics.
function numberValue(value: unknown) {
  if (typeof value !== 'string') return value
  const n = Number(value)
  return /^-?\d+$/.test(value) && Number.isSafeInteger(n) ? n : value
}
function columnType(raw: string, precision: Cell, scale: Cell, length: Cell, chars: Cell, unit: Cell) {
  if (raw === 'NUMBER' && precision !== null)
    return raw + '(' + precision + (scale !== null && Number(scale) !== 0 ? ',' + scale : '') + ')'
  if (raw === 'NUMBER' && scale !== null && Number(scale) !== -127) return 'NUMBER(*,' + scale + ')'
  if (raw === 'VARCHAR2' || raw === 'CHAR')
    return raw + '(' + (unit === 'C' ? chars + ' CHAR' : length + ' BYTE') + ')'
  if (raw === 'NVARCHAR2' || raw === 'NCHAR') return raw + '(' + chars + ')'
  if (raw === 'RAW') return raw + '(' + length + ')'
  return raw
}
export class OracleDriver extends Driver {
  private api!: typeof import('oracledb')
  private db!: Connection
  get disconnected() {
    return !!this.db && !this.db.isHealthy()
  }
  private tables: Table[] = []
  private manual = false
  private version = ''
  private get schema() {
    return this.profile.schema || this.profile.user.toUpperCase()
  }

  async open(testOnly = false) {
    this.api = (await import('oracledb')).default
    const p = this.profile
    if (this.tunnel) throw new Error(tr('当前 Oracle 驱动仅支持直连。'))
    const connectString =
      '(DESCRIPTION=(ADDRESS=(PROTOCOL=' +
      (p.tls ? 'TCPS' : 'TCP') +
      ')(HOST=' +
      p.host +
      ')(PORT=' +
      p.port +
      '))(CONNECT_DATA=(SERVER=DEDICATED)(SERVICE_NAME=' +
      p.database +
      ')))'
    // The thin driver treats a wallet as a client identity. A CA alone is a
    // trust root instead. Each connection runs in its own dedicated worker.
    const roots = p.tls && p.ca ? getCACertificates('default') : undefined
    try {
      if (roots) setDefaultCACertificates([p.ca])
      this.db = await this.api.getConnection({
        user: p.user,
        password: this.password,
        connectString,
        connectTimeout: 12,
        transportConnectTimeout: 10,
        sslServerDNMatch: true,
        sslAllowWeakDNMatch: false,
      })
    } finally {
      if (roots) setDefaultCACertificates(roots)
    }
    this.version = 'Oracle ' + this.db.oracleServerVersionString
    if (!testOnly || p.schema) await this.useSchema(this.schema)
    await this.db.execute(`ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,'
        NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS'
        NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF9'
        NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM'`)
  }
  async close() {
    await this.db?.close()
  }
  async cancel() {
    await this.db?.break()
  }
  async transaction(op: TransactionOp) {
    if (op === 'begin') this.manual = true
    else if (op === 'commit' || op === 'rollback') {
      await this.db[op]()
      this.manual = false
    } else if (op === 'save') await this.db.execute('SAVEPOINT dbsail_batch', {}, { autoCommit: false })
    else if (op === 'rollbackTo') await this.db.execute('ROLLBACK TO dbsail_batch', {}, { autoCommit: false })
  }
  async useSchema(schema: string) {
    await this.db.execute('ALTER SESSION SET CURRENT_SCHEMA = ' + this.q(schema))
    this.profile.schema = schema
  }
  async directory() {
    const groups = await this.rows(
      `SELECT u.username,COUNT(CASE WHEN c.table_type='TABLE' THEN 1 END),
        COUNT(CASE WHEN c.table_type IN ('VIEW','MATERIALIZED VIEW') THEN 1 END)
      FROM all_users u LEFT JOIN all_tab_comments c ON c.owner=u.username AND c.table_name NOT LIKE 'BIN$%'
      WHERE u.oracle_maintained='N' OR u.username=USER OR u.username=:1 GROUP BY u.username ORDER BY u.username`,
      [this.schema],
    )
    return {
      databases: [this.profile.database],
      schemaStats: groups.map(([name, tables, views]) => ({
        name: String(name),
        tables: Number(tables),
        views: Number(views),
      })),
    }
  }
  async probe() {
    const rows = await this.rows(
      `SELECT username FROM all_users WHERE oracle_maintained = 'N'
      OR username=USER OR username=:1 ORDER BY username`,
      [this.schema],
    )
    return {
      version: this.version,
      databases: [this.profile.database],
      schemas: rows.map(([name]) => String(name)),
    }
  }

  private async lob(value: Lob) {
    try {
      if (value.type === this.api.DB_TYPE_BFILE) return '⟨BFILE⟩'
      if (value.type === this.api.DB_TYPE_BLOB) return '⟨BLOB · ' + value.length + ' B⟩'
      if (value.length > MAX_BYTES / 3) throw new Error(tr('单个 CLOB 超过结果大小限制，请缩小查询范围'))
      return await value.getData()
    } finally {
      value.destroy()
    }
  }
  private async *read(sql: string, params: Cell[], grid: Grid, autoCommit = !this.manual) {
    const api = this.api
    const values = params.map((v, i) => {
      if (typeof v === 'string' && Buffer.byteLength(v) > 4000) {
        const nc = sql.includes('TO_NCLOB(:' + (i + 1) + ')')
        if (nc || sql.includes('TO_CLOB(:' + (i + 1) + ')') || Buffer.byteLength(v) > 32767)
          return { type: nc ? api.DB_TYPE_NCLOB : api.DB_TYPE_CLOB, val: v }
      }
      return parameter(v)
    })
    const result = await this.db.execute<unknown[]>(sql.replace(/;\s*$/, ''), values, {
      autoCommit,
      resultSet: true,
      outFormat: api.OUT_FORMAT_ARRAY,
      fetchArraySize: 64,
      fetchTypeHandler: (meta) => {
        if (meta.dbType === api.DB_TYPE_NUMBER) return { type: api.DB_TYPE_VARCHAR, converter: numberValue }
        if (/^TIMESTAMP/.test(meta.dbTypeName ?? ''))
          grid.notice = tr(
            'Oracle 直接查询的时间戳以毫秒显示。需要完整精度时请用 TO_CHAR 指定格式或打开表格。',
          )
      },
    })
    grid.affected = result.rowsAffected ?? 0
    const rs = result.resultSet
    if (!rs) return
    try {
      grid.fields = rs.metaData.map((c) => ({
        name: c.name,
        type: c.dbTypeName ?? '',
        binary: isBinary(c.dbTypeName ?? ''),
      }))
      const lobs = grid.fields.flatMap((f, i) =>
        /^(?:CLOB|NCLOB|BLOB|BFILE)$/i.test(f.type ?? '') ? [i] : [],
      )
      while (true) {
        const rows = await rs.getRows(lobs.length ? 1 : 64)
        if (!rows.length) break
        for (const row of rows) {
          for (const i of lobs) if (row[i] != null) row[i] = await this.lob(row[i] as Lob)
          for (const [i, value] of row.entries()) {
            if (value instanceof Date && !/WITH (?:LOCAL )?TIME ZONE/.test(grid.fields[i].type ?? '')) {
              const utc = new Date(value.getTime() - value.getTimezoneOffset() * 60000)
              row[i] = utc
                .toISOString()
                .slice(0, grid.fields[i].type === 'DATE' ? 19 : 23)
                .replace('T', ' ')
            }
          }
          yield row
        }
      }
    } finally {
      await rs.close()
    }
  }
  async *stream(sql: string, params: Cell[]) {
    yield* this.read(sql, params, EMPTY())
  }
  async query(sql: string, params: Cell[] = [], max = 10000) {
    const grid = EMPTY(),
      add = collector(grid, max)
    for await (const row of this.read(sql, params, grid)) if (!add(row)) break
    return grid
  }

  async insertMany(prefix: string, rows: Cell[][], types: string[]) {
    // One statement with array binds also works before multi-row VALUES.
    // Oracle needs a consistent bind type per column across all rows.
    const data = rows.map((row) =>
      row.map((value, i) => {
        if (value === '') throw new Error(tr('Oracle 会把空字符串存为 NULL，请先将空值明确设置为 NULL。'))
        return parameter(columnValue('oracle', types[i], value))
      }),
    )
    const defs = data[0].map((_, i) => {
      if (
        data.some((row) => typeof row[i] === 'number') &&
        data.every((row) => row[i] === null || typeof row[i] === 'number')
      )
        return { type: this.api.DB_TYPE_NUMBER }
      let maxSize = 1
      for (const row of data)
        if (row[i] !== null) {
          const value = String(row[i])
          row[i] = value
          maxSize = Math.max(maxSize, Buffer.byteLength(value))
        }
      return { type: this.api.DB_TYPE_VARCHAR, maxSize }
    })
    const sql = prefix + 'VALUES (' + defs.map((_, i) => ':' + (i + 1)).join(', ') + ')'
    const result = await this.db.executeMany(sql, data, { bindDefs: defs, autoCommit: false })
    return { ...EMPTY(), affected: result.rowsAffected ?? 0 }
  }
  async explain(sql: string, _params: Cell[]) {
    // EXPLAIN PLAN populates PLAN_TABLE. Never commit the caller's writes,
    // and remove only entries generated by this request.
    const id = randomBytes(12).toString('hex')
    if (this.manual) await this.db.execute('SAVEPOINT dbsail_plan')
    try {
      // The SQL text retains bind markers. EXPLAIN PLAN itself exposes no binds.
      await this.db.execute("EXPLAIN PLAN SET STATEMENT_ID = '" + id + "' FOR " + sql, [], {
        autoCommit: false,
      })
      const grid = EMPTY(),
        add = collector(grid, 5000)
      for await (const row of this.read(
        `SELECT id,parent_id,operation,options,object_name,cardinality,cost,access_predicates,filter_predicates
        FROM plan_table WHERE statement_id=:1 ORDER BY id`,
        [id],
        grid,
        false,
      ))
        if (!add(row)) break
      return grid
    } finally {
      if (this.manual) await this.db.execute('ROLLBACK TO dbsail_plan')
      else await this.db.rollback()
    }
  }

  async catalog(schema = this.schema) {
    const tables = new Map<string, Table>()
    const scope = [schema]
    const objects = await this.rows(
      `SELECT table_name,table_type,comments FROM all_tab_comments
      WHERE owner=:1 AND table_type IN ('TABLE','VIEW','MATERIALIZED VIEW')
      AND table_name NOT LIKE 'BIN$%' ORDER BY table_name`,
      scope,
    )
    for (const [name, type, comment] of objects) {
      const t = obj(String(name), type === 'TABLE' ? 'table' : 'view', String(comment ?? ''))
      t.schema = schema
      tables.set(t.name, t)
    }
    const columns = await this.rows(
      `SELECT c.table_name,c.column_name,c.data_type,c.data_precision,c.data_scale,
      c.data_length,c.char_length,c.char_used,c.nullable,c.virtual_column,c.identity_column,
      i.generation_type,m.comments,c.data_default
      FROM all_tab_cols c LEFT JOIN all_col_comments m ON m.owner=c.owner AND m.table_name=c.table_name AND m.column_name=c.column_name
      LEFT JOIN all_tab_identity_cols i ON i.owner=c.owner AND i.table_name=c.table_name AND i.column_name=c.column_name
      WHERE c.owner=:1 AND c.hidden_column='NO' ORDER BY c.table_name,c.column_id`,
      scope,
    )
    for (const [
      table,
      name,
      raw,
      prec,
      scale,
      length,
      chars,
      unit,
      nullable,
      virtual,
      identity,
      mode,
      comment,
      def,
    ] of columns) {
      const t = tables.get(String(table))
      if (!t) continue
      const type = columnType(String(raw), prec, scale, length, chars, unit)
      t.columns.push(
        col(String(name), type, {
          nullable: nullable === 'Y',
          generated: virtual === 'YES' || mode === 'ALWAYS',
          auto: identity === 'YES',
          comment: String(comment ?? ''),
          default: def === null ? null : String(def).trim(),
        }),
      )
    }
    const indexes = await this.rows(
      `SELECT i.table_name,i.index_name,c.column_name,i.uniqueness,pk.constraint_name
      FROM all_indexes i JOIN all_ind_columns c ON c.index_owner=i.owner AND c.index_name=i.index_name AND c.table_name=i.table_name
      LEFT JOIN all_constraints pk ON pk.index_owner=i.owner AND pk.index_name=i.index_name AND pk.constraint_type='P'
      WHERE i.table_owner=:1 AND i.index_type<>'LOB' ORDER BY i.table_name,i.index_name,c.column_position`,
      scope,
    )
    for (const [table, name, column, unique, primary] of indexes) {
      const t = tables.get(String(table))
      if (!t) continue
      let idx = t.indexes.find((i) => i.name === name)
      if (!idx) {
        idx = { name: String(name), columns: [], primary: !!primary, unique: unique === 'UNIQUE' }
        t.indexes.push(idx)
      }
      idx.columns.push(String(column))
    }
    const keys = await this.rows(
      `SELECT a.table_name,a.constraint_name,a.constraint_type,c.column_name,t.table_name,t.column_name
      FROM all_constraints a JOIN all_cons_columns c ON c.owner=a.owner AND c.constraint_name=a.constraint_name AND c.table_name=a.table_name
      LEFT JOIN all_cons_columns t ON t.owner=a.r_owner AND t.constraint_name=a.r_constraint_name AND t.position=c.position
      WHERE a.owner=:1 AND a.status='ENABLED' AND (a.constraint_type='P' OR (a.constraint_type='R' AND a.r_owner=a.owner))
      ORDER BY a.table_name,a.constraint_name,c.position`,
      scope,
    )
    for (const [table, name, kind, column, to, target] of keys) {
      const t = tables.get(String(table))
      if (!t) continue
      if (kind === 'P') {
        const c = t.columns.find((c) => c.name === column)
        if (c) c.pk = true
      } else if (to && target)
        t.refs.push({ name: String(name), column: String(column), table: String(to), target: String(target) })
    }
    const list = [...tables.values()].filter((t) => t.columns.length)
    if (schema === this.schema) this.tables = list
    return {
      version: this.version,
      database: this.profile.database,
      schema,
      tables: list,
    }
  }
  async ddl(t: Table) {
    if (t.kind === 'table') return tableDefinition('oracle', t, this.tables, this.schema)
    const body = await this.scalar('SELECT text FROM all_views WHERE owner=:1 AND view_name=:2', [
      this.schema,
      t.name,
    ])
    if (!body) throw new Error(tr('无法读取视图定义，请检查当前用户的访问权限。'))
    return (
      'CREATE VIEW ' +
      this.q(t.name) +
      ' (' +
      t.columns.map((c) => this.q(c.name)).join(', ') +
      ') AS\n' +
      String(body).trim() +
      ';'
    )
  }
}
