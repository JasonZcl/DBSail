import type { EventEmitter } from 'node:events'
import * as fb from 'node-firebird'
import { tr } from '../../../shared/i18n'
import { type Catalog, type Cell, type Field, type Grid, type Table } from '../../../shared/model'
import { columnValue } from '../../../shared/sql/statements'
import { Driver, EMPTY, collector, col, obj, type TransactionOp } from '../base'
import { tableDefinition } from '../definition'

// node-firebird exposes SQLDA descriptors on its prepared wire statements.
// Keep the driver-specific surface here. A regular queryAsync buffers every
// row, which would defeat the result limit for large tables.
type Descriptor = {
  type: number
  subType?: number
  scale?: number
  length?: number
  alias?: string
  field?: string
  relation?: string
}
type Prepared = fb.Statement & { type: number; output?: Descriptor[]; plan?: string }
type WithPlan = fb.Transaction & {
  connection: {
    prepare(
      tx: fb.Transaction,
      sql: string,
      plan: true,
      cb: (e: Error | null, statement: Prepared) => void,
    ): void
  }
}
const sqlTypes: Record<number, string> = {
  448: 'VARCHAR',
  452: 'CHAR',
  480: 'DOUBLE PRECISION',
  482: 'FLOAT',
  496: 'INTEGER',
  500: 'SMALLINT',
  510: 'TIMESTAMP',
  520: 'BLOB',
  540: 'ARRAY',
  560: 'TIME',
  570: 'DATE',
  580: 'BIGINT',
  32748: 'TIMESTAMP WITH TIME ZONE',
  32750: 'TIME WITH TIME ZONE',
  32752: 'INT128',
  32754: 'TIMESTAMP WITH TIME ZONE',
  32756: 'TIME WITH TIME ZONE',
  32760: 'DECFLOAT(16)',
  32762: 'DECFLOAT(34)',
  32764: 'BOOLEAN',
}
function field(d: Descriptor, i: number): Field {
  const type =
    d.subType === 1 && [496, 500, 580, 32752].includes(d.type)
      ? 'NUMERIC'
      : d.subType === 2 && [496, 500, 580, 32752].includes(d.type)
        ? 'DECIMAL'
        : (sqlTypes[d.type] ?? 'UNKNOWN')
  const binary = type === 'BLOB' || type === 'ARRAY'
  return {
    name: d.alias || d.field || 'column_' + (i + 1),
    type,
    binary,
    origin: d.relation && d.field ? { table: d.relation, column: d.field } : undefined,
  }
}
const dbTypes: Record<number, string> = {
  7: 'SMALLINT',
  8: 'INTEGER',
  9: 'QUAD',
  10: 'FLOAT',
  11: 'D_FLOAT',
  12: 'DATE',
  13: 'TIME',
  14: 'CHAR',
  16: 'BIGINT',
  23: 'BOOLEAN',
  24: 'DECFLOAT(16)',
  25: 'DECFLOAT(34)',
  26: 'INT128',
  27: 'DOUBLE PRECISION',
  28: 'TIME WITH TIME ZONE',
  29: 'TIMESTAMP WITH TIME ZONE',
  35: 'TIMESTAMP',
  37: 'VARCHAR',
  40: 'CSTRING',
  261: 'BLOB',
}
export function firebirdType(code: number, sub: number, precision: number, scale: number, size: number) {
  if ([7, 8, 16, 26].includes(code) && (sub === 1 || sub === 2))
    return (sub === 2 ? 'DECIMAL' : 'NUMERIC') + '(' + precision + ',' + Math.abs(scale) + ')'
  if (code === 14 || code === 37) return dbTypes[code] + '(' + size + ')'
  if (code === 261 && sub === 1) return 'BLOB SUB_TYPE TEXT'
  return dbTypes[code] ?? 'UNKNOWN'
}
const meta = (column: string) => 'CAST(SUBSTRING(' + column + ' FROM 1 FOR 4096) AS VARCHAR(4096))'
const str = (v: Cell) => (v === null ? undefined : String(v))
function values(row: unknown[], fields: Field[]) {
  return row.map((value, i) =>
    value !== null && (fields[i]?.binary || typeof value === 'function') ? '⟨' + fields[i].type + '⟩' : value,
  )
}

export class FirebirdDriver extends Driver {
  private db?: fb.Database
  private tx?: fb.Transaction
  private version = ''
  private tables: Table[] = []
  private lost = false
  get disconnected() {
    return this.lost
  }
  async open() {
    const p = this.profile
    this.db = await fb.attachAsync({
      host: p.host,
      port: p.port,
      database: p.database,
      user: p.user,
      password: this.password,
      encoding: 'UTF8',
      numericMode: 'string',
      dateStrings: true,
      authPlugins: ['Srp256', 'Srp'],
      wireCrypt: fb.WIRE_CRYPT_REQUIRED,
      connectTimeout: 12000,
      statementCacheSize: 0,
      maxInlineBlobSize: 0,
    })
    const events = this.db as fb.Database & EventEmitter
    events.on('error', () => {
      this.lost = true
    })
    events.on('reconnect', () => {
      this.lost = true
    })
    const version = String(
      await this.scalar("SELECT RDB$GET_CONTEXT('SYSTEM', 'ENGINE_VERSION') FROM RDB$DATABASE"),
    )
    if (!/^[45]\./.test(version)) throw Error(tr('请连接 Firebird 4 或 5 数据库。'))
    this.version = 'Firebird ' + version
  }
  private ready() {
    if (this.lost || !this.db) throw Error(tr('连接已断开，请重新连接'))
    return this.db
  }
  async probe() {
    return { version: this.version, databases: [this.profile.database], schemas: [] }
  }
  private start() {
    return this.ready().transactionAsync({
      isolation: fb.ISOLATION_READ_COMMITTED,
      readOnly: this.profile.readOnly,
    })
  }
  async transaction(op: TransactionOp) {
    if (op === 'begin') {
      if (this.tx) throw Error(tr('事务已开启'))
      this.tx = await this.start()
      return
    }
    if (!this.tx) throw Error(tr('没有正在进行的事务'))
    if (op === 'commit' || op === 'rollback') {
      if (op === 'commit') await this.tx.commitAsync()
      else await this.tx.rollbackAsync()
      this.tx = undefined
    } else await super.transaction(op)
  }
  private async run<T>(callback: (tx: fb.Transaction) => Promise<T>) {
    this.ready()
    if (this.tx) return callback(this.tx)
    const tx = await this.start()
    try {
      const result = await callback(tx)
      await tx.commitAsync()
      return result
    } catch (e) {
      await tx.rollbackAsync().catch(() => {
        this.lost = true
      })
      throw e
    }
  }
  async close() {
    const current = this.db
    this.db = undefined
    try {
      await this.tx?.rollbackAsync()
    } finally {
      this.tx = undefined
      await current?.detachAsync()
    }
  }
  async cancel() {
    await this.db?.cancelAsync()
  }
  async explain(sql: string, _params: Cell[]): Promise<Grid> {
    return this.run(async (tx) => {
      // Firebird supplies the optimizer plan during preparation. Never execute
      // the statement to obtain a plan, even if it contains parameters.
      const st = await new Promise<Prepared>((resolve, reject) =>
        (tx as WithPlan).connection.prepare(tx, sql, true, (e, s) => (e ? reject(e) : resolve(s))),
      )
      try {
        if (!st.plan) throw Error(tr('Firebird 没有返回执行计划。'))
        return { ...EMPTY(), fields: [{ name: 'PLAN', type: 'VARCHAR' }], rows: [[st.plan.trim()]] }
      } finally {
        await st.dropAsync()
      }
    })
  }
  private async *cursor(
    st: Prepared,
    tx: fb.Transaction,
    params: Cell[],
    fields: Field[],
    max = Number.MAX_SAFE_INTEGER,
  ) {
    await st.executeAsync(tx, params)
    // Limit the wire batch by both number of rows and declared row width.
    const width = (st.output ?? []).reduce((n, d) => n + Math.max(16, d.length ?? 0), 0)
    const batch = Math.max(1, Math.min(256, Math.floor((1024 * 1024) / Math.max(width, 1))))
    let count = 0
    for (;;) {
      const result = (await st.fetchAsync(tx, Math.min(batch, max + 1 - count))) as {
        data: unknown[][]
        fetched: boolean
      }
      for (const row of result.data) {
        yield values(row, fields)
        if (++count > max) return
      }
      if (result.fetched || !result.data.length) return
    }
  }
  async query(sql: string, params: Cell[] = [], max = 50000): Promise<Grid> {
    return this.run(async (tx) => {
      const st = (await tx.newStatementAsync(sql)) as Prepared
      if (st.type === 1 || st.type === 12) {
        try {
          const grid = EMPTY()
          grid.fields = (st.output ?? []).map(field)
          const add = collector(grid, max)
          for await (const row of this.cursor(st, tx, params, grid.fields, max)) if (!add(row)) break
          return grid
        } finally {
          await st.dropAsync()
        }
      }
      await st.dropAsync()
      const result = await tx.executeAsync<unknown[]>(sql, params, { withMeta: true })
      const grid = EMPTY()
      grid.fields = result.fields.map(field)
      grid.affected = result.affectedRows ?? 0
      if (result.warnings.length) grid.warningCount = result.warnings.length
      if (result.rows?.length) {
        const add = collector(grid, max)
        const rows = Array.isArray(result.rows[0]) ? (result.rows as unknown[][]) : [result.rows as unknown[]]
        for (const row of rows) if (!add(values(row, grid.fields))) break
      }
      return grid
    })
  }
  async *stream(sql: string, params: Cell[]): AsyncGenerator<unknown[]> {
    this.ready()
    const owned = !this.tx
    const tx = this.tx ?? (await this.start())
    try {
      const st = (await tx.newStatementAsync(sql)) as Prepared
      try {
        if (st.type !== 1) throw Error(tr('Firebird 流式读取仅支持 SELECT 查询。'))
        yield* this.cursor(st, tx, params, (st.output ?? []).map(field))
      } finally {
        await st.dropAsync()
      }
    } finally {
      if (owned) await tx.rollbackAsync()
    }
  }
  async insertMany(prefix: string, rows: Cell[][], types: string[]) {
    return this.run(async (tx) => {
      const sql = prefix + 'VALUES (' + types.map(() => '?').join(', ') + ')'
      const batch = rows.map((row) => row.map((v, i) => columnValue('firebird', types[i], v)))
      const result = await tx.executeBatchAsync(sql, batch, { multiError: false })
      if (!result.success) throw result.errors[0]?.error ?? Error(tr('数据库操作失败'))
      return { ...EMPTY(), affected: result.recordCount }
    })
  }
  async catalog(): Promise<Catalog> {
    const tables = new Map<string, Table>()
    const fields = await this.rows(`SELECT TRIM(TRAILING FROM r.RDB$RELATION_NAME),
   CASE WHEN r.RDB$VIEW_BLR IS NULL THEN 0 ELSE 1 END,
   TRIM(TRAILING FROM rf.RDB$FIELD_NAME), f.RDB$FIELD_TYPE, f.RDB$FIELD_SUB_TYPE,
   f.RDB$FIELD_PRECISION, f.RDB$FIELD_SCALE, f.RDB$CHARACTER_LENGTH,
   COALESCE(rf.RDB$NULL_FLAG, f.RDB$NULL_FLAG, 0), rf.RDB$IDENTITY_TYPE,
   ${meta('COALESCE(rf.RDB$DEFAULT_SOURCE, f.RDB$DEFAULT_SOURCE)')},
   ${meta('f.RDB$COMPUTED_SOURCE')},${meta('rf.RDB$DESCRIPTION')},${meta('r.RDB$DESCRIPTION')},
   f.RDB$DIMENSIONS
   FROM RDB$RELATIONS r JOIN RDB$RELATION_FIELDS rf ON rf.RDB$RELATION_NAME=r.RDB$RELATION_NAME
   JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME=rf.RDB$FIELD_SOURCE
   WHERE COALESCE(r.RDB$SYSTEM_FLAG,0)=0 ORDER BY r.RDB$RELATION_NAME,rf.RDB$FIELD_POSITION`)
    for (const [
      table,
      view,
      name,
      code,
      sub,
      precision,
      scale,
      size,
      required,
      identity,
      def,
      expr,
      comment,
      desc,
      dimensions,
    ] of fields) {
      const key = String(table)
      let t = tables.get(key)
      if (!t) {
        t = obj(key, Number(view) ? 'view' : 'table', str(desc))
        tables.set(key, t)
      }
      const type = dimensions
        ? 'ARRAY'
        : firebirdType(Number(code), Number(sub), Number(precision), Number(scale), Number(size))
      t.columns.push(
        col(String(name), type, {
          nullable: !Number(required),
          auto: identity !== null,
          generated: expr !== null || identity === 0 || !!dimensions,
          comment: str(comment),
          default: str(expr) ?? str(def)?.replace(/^DEFAULT\s+/i, '') ?? null,
        }),
      )
    }
    const indexes = await this
      .rows(`SELECT TRIM(TRAILING FROM i.RDB$RELATION_NAME), TRIM(TRAILING FROM i.RDB$INDEX_NAME),
   i.RDB$UNIQUE_FLAG, TRIM(TRAILING FROM c.RDB$CONSTRAINT_TYPE), TRIM(TRAILING FROM s.RDB$FIELD_NAME),
   TRIM(TRAILING FROM other.RDB$RELATION_NAME), TRIM(TRAILING FROM remote.RDB$FIELD_NAME),
   TRIM(TRAILING FROM c.RDB$CONSTRAINT_NAME)
   FROM RDB$INDICES i JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME=i.RDB$INDEX_NAME
   LEFT JOIN RDB$RELATION_CONSTRAINTS c ON c.RDB$INDEX_NAME=i.RDB$INDEX_NAME
   LEFT JOIN RDB$INDICES other ON other.RDB$INDEX_NAME=i.RDB$FOREIGN_KEY
   LEFT JOIN RDB$INDEX_SEGMENTS remote ON remote.RDB$INDEX_NAME=other.RDB$INDEX_NAME AND remote.RDB$FIELD_POSITION=s.RDB$FIELD_POSITION
   WHERE COALESCE(i.RDB$SYSTEM_FLAG,0)=0 ORDER BY i.RDB$INDEX_NAME,s.RDB$FIELD_POSITION`)
    for (const [table, index, unique, constraint, column, target, other, fk] of indexes) {
      const t = tables.get(String(table))
      if (!t) continue
      const pk = constraint === 'PRIMARY KEY'
      const name = String(index)
      let item = t.indexes.at(-1)
      if (!item || item.name !== name) {
        item = { name, columns: [], unique: !!Number(unique), primary: pk }
        t.indexes.push(item)
      }
      item.columns.push(String(column))
      const c = t.columns.find((c) => c.name === column)
      if (c && pk) {
        c.pk = true
        c.nullable = false
      }
      if (target && other)
        t.refs.push({ column: String(column), table: String(target), target: String(other), name: str(fk) })
    }
    this.tables = [...tables.values()]
    return { tables: this.tables, version: this.version, database: this.profile.database, schema: '' }
  }
  async ddl(t: Table) {
    if (t.kind === 'view') {
      const result = await this.scalar(
        'SELECT CAST(SUBSTRING(RDB$VIEW_SOURCE FROM 1 FOR 8191) AS VARCHAR(8191)) FROM RDB$RELATIONS WHERE RDB$RELATION_NAME=?',
        [t.name],
      )
      if (!result || String(result).length >= 8191) throw Error(tr('无法读取完整的 Firebird 视图定义。'))
      return 'CREATE VIEW ' + this.q(t.name) + ' AS\n' + result + ';'
    }
    return tableDefinition('firebird', t, this.tables, '')
  }
}
