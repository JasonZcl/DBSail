import { tr } from '../../shared/i18n'
import { Client, type ClientConfig, type QueryResult, types } from 'pg'
import Cursor from 'pg-cursor'
import type { Cell, Table } from '../../shared/model'
import { Driver, EMPTY, col, collector, obj } from './base'

const oid = Object.fromEntries(Object.entries(types.builtins).map(([k, v]) => [v, k]))
// Keep timestamps, JSON, decimal, int8 and arrays as the server sent them.
const parsers = {
  getTypeParser: (id: number) => {
    if ([16, 17, 21, 23, 26, 700, 701].includes(id)) return types.getTypeParser(id, 'text')
    return (value: string) => value
  },
}
// PGWire is also supported by QuestDB, which has different catalog, SQL and cancellation semantics.
export abstract class PgWireDriver extends Driver {
  protected db!: Client
  protected origins = new Map<string, { table: string; column: string }>()
  protected broken = false
  protected async options(): Promise<ClientConfig> {
    const stream = await this.tunnel?.stream()
    const p = this.profile
    return {
      host: p.host,
      stream: stream ? () => stream : undefined,
      port: p.port,
      user: p.user,
      password: async () => this.password,
      database:
        p.database ||
        (p.engine === 'questdb' ? 'qdb' : p.engine === 'cockroachdb' ? 'defaultdb' : 'postgres'),
      ssl: p.tls ? { rejectUnauthorized: true, ca: p.ca || undefined } : false,
      application_name: 'DBSail',
      connectionTimeoutMillis: 10000,
      keepAlive: true,
      types: parsers as ClientConfig['types'],
    }
  }
  protected async openWire() {
    const client = new Client(await this.options())
    this.db = client
    client.on('error', () => {
      if (this.db === client) this.broken = true
    })
    await client.connect()
    this.broken = false
  }
  protected async ensureWire() {
    if (this.broken) throw new Error(tr('连接已断开，请重新连接'))
  }
  async close() {
    await this.db?.end()
  }
  async *stream(sql: string, params: Cell[]) {
    await this.ensureWire()
    const cursor = this.db.query(
      new Cursor<unknown[]>(sql, params, { rowMode: 'array', types: parsers as ClientConfig['types'] }),
    )
    try {
      let size = 128
      while (true) {
        const rows = await new Promise<unknown[][]>((resolve, reject) =>
          cursor.read(size, (err, data) => (err ? reject(err) : resolve(data))),
        )
        for (const row of rows) yield row
        if (rows.length < size) break
        const largest = Math.max(
          1,
          ...rows.map((r) => r.reduce<number>((n, v) => n + (typeof v === 'string' ? v.length * 3 : 16), 0)),
        )
        size = Math.max(1, Math.min(512, Math.floor(2_000_000 / largest)))
      }
    } finally {
      if (!this.broken) await cursor.close()
    }
  }
  async query(sql: string, params: Cell[] = [], max = 10000) {
    await this.ensureWire()
    const grid = EMPTY(),
      add = collector(grid, max)
    const cursor = this.db.query(
      new Cursor<unknown[]>(sql, params, { rowMode: 'array', types: parsers as ClientConfig['types'] }),
    )
    try {
      const size = Math.min(512, max + 1)
      while (true) {
        const result = await new Promise<QueryResult<unknown[]>>((resolve, reject) => {
          cursor.read(size, (err, _rows, res) => (err ? reject(err) : resolve(res)))
        })
        if (!grid.fields.length)
          grid.fields = result.fields.map((f) => ({
            name: f.name,
            type: oid[f.dataTypeID] ?? 'TEXT',
            origin: f.tableID && f.columnID ? this.origins.get(f.tableID + '/' + f.columnID) : undefined,
          }))
        for (const r of result.rows) if (!add(r)) break
        if (!grid.fields.length) grid.affected = result.rowCount ?? 0
        if (grid.more || result.rows.length < size) break
      }
      return grid
    } finally {
      if (!this.broken) await cursor.close()
    }
  }
}
export class PgDriver extends PgWireDriver {
  private pid = 0
  private sessionId = ''
  private get cockroach() {
    return this.profile.engine === 'cockroachdb'
  }
  async open(testOnly = false) {
    await this.openWire()
    if (this.cockroach) {
      this.sessionId = String(await this.scalar('SHOW session_id'))
      // CockroachDB can commit an open transaction before CREATE TABLE.
      // A failed import must roll back its newly created target as well.
      await this.query('SET autocommit_before_ddl = off')
    } else this.pid = Number(await this.scalar('SELECT pg_backend_pid()'))
    if (this.profile.readOnly) await this.query('SET default_transaction_read_only = on')
    if (!testOnly || this.profile.schema) {
      const schema = this.profile.schema || 'public'
      if (
        !(await this.scalar(
          "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1 AND has_schema_privilege(oid,'USAGE'))",
          [schema],
        ))
      )
        throw new Error(tr('找不到架构 {0}', schema))
      await this.query('SET search_path TO ' + this.q(schema))
    }
  }
  async cancel() {
    if ((!this.pid && !this.sessionId) || this.broken) return
    const killer = new Client(await this.options())
    killer.on('error', () => {})
    try {
      await killer.connect()
      if (this.cockroach)
        await killer.query(
          'CANCEL QUERIES SELECT query_id FROM [SHOW CLUSTER QUERIES] WHERE session_id = $1',
          [this.sessionId],
        )
      else await killer.query('SELECT pg_cancel_backend($1)', [this.pid])
    } finally {
      await killer.end()
    }
  }
  private async version() {
    if (this.cockroach) return String(await this.scalar('SELECT version()')).split(' (')[0]
    return 'PostgreSQL ' + (await this.scalar("SELECT current_setting('server_version')"))
  }
  async probe() {
    return {
      version: await this.version(),
      databases: (
        await this.rows(
          "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate AND has_database_privilege(datname,'CONNECT') ORDER BY datname",
        )
      ).map((r) => String(r[0])),
      schemas: (
        await this.rows(
          "SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' AND has_schema_privilege(oid,'USAGE') ORDER BY nspname",
        )
      )
        .map((r) => String(r[0]))
        .filter((name) => !this.cockroach || name !== 'crdb_internal'),
    }
  }
  async catalog() {
    const schema = this.profile.schema || 'public'
    const defs = new Map<string, Table>()
    const objects = await this.rows(
      `SELECT c.relname,c.relkind,obj_description(c.oid,'pg_class')
      FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
      WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname`,
      [schema],
    )
    for (const [name, kind, comment] of objects)
      defs.set(
        String(name),
        obj(String(name), kind === 'm' || kind === 'v' ? 'view' : 'table', String(comment || '')),
      )
    const columns = await this.rows(
      `SELECT c.relname,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
      pg_get_expr(d.adbin,d.adrelid),a.attidentity,a.attgenerated,col_description(c.oid,a.attnum),c.oid::text,a.attnum
      FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid JOIN pg_attribute a ON a.attrelid=c.oid
      LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
      WHERE n.nspname=$1 AND a.attnum>0 AND NOT a.attisdropped AND c.relkind IN ('r','p','v','m','f')
      ${
        this.cockroach
          ? `AND NOT EXISTS (SELECT 1 FROM information_schema.columns h
        WHERE h.table_schema=n.nspname AND h.table_name=c.relname AND h.column_name=a.attname AND h.is_hidden='YES')`
          : ''
      }
      ORDER BY c.relname,a.attnum`,
      [schema],
    )
    const origins = new Map<string, { table: string; column: string }>()
    for (const [table, n, type, required, d, identity, gen, comment, oid, att] of columns) {
      origins.set(oid + '/' + att, { table: String(table), column: String(n) })
      defs.get(String(table))?.columns.push(
        col(String(n), String(type), {
          nullable: !required,
          default: d === null ? null : String(d),
          auto: !!identity || /^nextval\(/.test(String(d)),
          generated: !!gen || identity === 'a',
          comment: String(comment || ''),
        }),
      )
    }
    this.origins = origins
    const links = await this.rows(
      `SELECT c.relname,a.attname,r.relname,b.attname,f.conname
      FROM pg_constraint f JOIN pg_class c ON c.oid=f.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_class r ON r.oid=f.confrelid
      JOIN LATERAL unnest(f.conkey,f.confkey) AS pair(src,dst) ON true
      JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=pair.src
      JOIN pg_attribute b ON b.attrelid=r.oid AND b.attnum=pair.dst
      WHERE f.contype='f' AND r.relnamespace=n.oid AND n.nspname=$1`,
      [schema],
    )
    for (const [t, c, r, target, k] of links)
      defs
        .get(String(t))
        ?.refs.push({ column: String(c), table: String(r), target: String(target), name: String(k) })
    const indexes = await this.rows(
      `SELECT t.relname,i.relname,a.attname,x.indisunique,x.indisprimary,pg_get_indexdef(x.indexrelid)
      FROM pg_index x JOIN pg_class t ON t.oid=x.indrelid JOIN pg_class i ON i.oid=x.indexrelid
      JOIN pg_namespace n ON n.oid=t.relnamespace JOIN LATERAL unnest(x.indkey) WITH ORDINALITY AS z(num,ord) ON true
      LEFT JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=z.num
      WHERE n.nspname=$1 ORDER BY t.relname,i.relname,z.ord`,
      [schema],
    )
    for (const [t, n, c, unique, primary, sql] of indexes) {
      const tab = defs.get(String(t))
      if (!tab) continue
      if (this.cockroach && c !== null && !tab.columns.some((field) => field.name === c)) continue
      let index = tab.indexes.find((i) => i.name === n)
      if (!index) {
        index = { name: String(n), columns: [], unique: !!unique, primary: !!primary, sql: String(sql) }
        tab.indexes.push(index)
      }
      index.columns.push(String(c ?? tr('(表达式)')))
      const field = tab.columns.find((x) => x.name === c)
      if (primary && field) field.pk = true
    }
    return {
      version: await this.version(),
      schema,
      database: this.profile.database,
      tables: [...defs.values()],
    }
  }
  async ddl(t: Table) {
    const name = this.q(this.profile.schema || 'public') + '.' + this.q(t.name)
    if (this.cockroach) return String((await this.rows('SHOW CREATE TABLE ' + name))[0][1])
    if (t.kind === 'view')
      return (
        'CREATE VIEW ' +
        name +
        ' AS\n' +
        String(await this.scalar('SELECT pg_get_viewdef($1::regclass,true)', [name]))
      )
    const lines = t.columns.map((c) => {
      const opt =
        c.generated && c.default
          ? ' GENERATED ALWAYS AS (' + c.default + ') STORED'
          : c.default
            ? ' DEFAULT ' + c.default
            : c.auto
              ? ' GENERATED ' + (c.generated ? 'ALWAYS' : 'BY DEFAULT') + ' AS IDENTITY'
              : ''
      return this.q(c.name) + ' ' + c.type + opt + (c.nullable ? '' : ' NOT NULL')
    })
    const constraints = await this.rows(
      "SELECT conname,pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=$1::regclass AND contype IN ('p','u','f','c','x')",
      [name],
    )
    lines.push(...constraints.map(([n, def]) => 'CONSTRAINT ' + this.q(String(n)) + ' ' + def))
    return (
      'CREATE TABLE ' +
      name +
      ' (\n  ' +
      lines.join(',\n  ') +
      '\n);' +
      t.indexes
        .filter((i) => !constraints.some(([n]) => n === i.name))
        .map((i) => '\n' + i.sql + ';')
        .join('')
    )
  }
}
