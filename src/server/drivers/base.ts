import { tr } from '../../shared/i18n'
import type { Tunnel } from '../connections/ssh'
import type {
  Cell,
  Grid,
  Profile,
  Table,
  Catalog,
  Column,
  TxOp,
  Output,
  DatabaseDirectory,
} from '../../shared/model'
import { MAX_BYTES, isMysql } from '../../shared/model'
import { quote, Binder, columnValue } from '../../shared/sql/statements'

export type Probe = Output<'test'>
export type TransactionOp = TxOp | 'save' | 'rollbackTo' | 'release'
export const EMPTY = (): Grid => ({ fields: [], rows: [], more: false, affected: 0 })
export function cell(value: unknown): Cell {
  if (value === undefined || value === null) return null
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString()
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (value instanceof Uint8Array) return `⟨BLOB · ${value.byteLength} B⟩`
  if (value instanceof Date) return value.toISOString()
  return JSON.stringify(value)
}
export function rowCost(row: Cell[]) {
  let size = 24
  for (const v of row) size += typeof v === 'string' ? v.length * 3 + 8 : 16
  return size
}
export function collector(grid: Grid, max: number) {
  let bytes = 0
  return (row: unknown[]) => {
    if (grid.rows.length >= max || grid.more) {
      grid.more = true
      return false
    }
    const values = row.map((value, i) => {
      if (value instanceof Uint8Array && grid.fields[i]) grid.fields[i].binary = true
      return cell(value)
    })
    bytes += rowCost(values)
    if (bytes > MAX_BYTES) {
      if (!grid.rows.length) throw new Error(tr('单行超过结果大小限制，请减少所选字段'))
      grid.more = true
      return false
    }
    grid.rows.push(values)
    return true
  }
}
export const obj = (name: string, kind: Table['kind'], comment?: string): Table => ({
  name,
  kind,
  comment,
  columns: [],
  refs: [],
  indexes: [],
})
export const col = (name: string, type: string, opts: Partial<Column> = {}): Column => ({
  name,
  type,
  pk: false,
  nullable: true,
  default: null,
  generated: false,
  auto: false,
  ...opts,
})
export abstract class Driver {
  constructor(
    readonly profile: Profile,
    protected readonly password: string,
    protected readonly tunnel?: Tunnel,
  ) {}
  get disconnected() {
    return false
  }
  abstract open(testOnly?: boolean): Promise<void>
  abstract close(): Promise<void>
  abstract probe(): Promise<Probe>
  abstract query(sql: string, params?: Cell[], max?: number): Promise<Grid>
  abstract stream(sql: string, params: Cell[]): AsyncGenerator<unknown[]>
  abstract catalog(schema?: string): Promise<Catalog>
  async directory(): Promise<DatabaseDirectory> {
    const data = await this.probe()
    return {
      databases: data.databases,
      schemaStats:
        data.schemaStats ?? data.schemas.map((name) => ({ name, tables: 0, views: 0, unloaded: true })),
    }
  }
  abstract ddl(t: Table): Promise<string>
  async insertMany(prefix: string, rows: Cell[][], types: string[]): Promise<Grid> {
    const bind = new Binder(this.profile.engine)
    const values = rows.map(
      (row) =>
        '(' +
        row.map((value, i) => bind.bind(columnValue(this.profile.engine, types[i], value))).join(', ') +
        ')',
    )
    return this.query(prefix + 'VALUES ' + values.join(', '), bind.values)
  }
  async transaction(op: TransactionOp) {
    const sql = {
      begin: isMysql(this.profile.engine) ? 'START TRANSACTION' : 'BEGIN',
      commit: 'COMMIT',
      rollback: 'ROLLBACK',
      save: 'SAVEPOINT dbsail_batch',
      rollbackTo: 'ROLLBACK TO SAVEPOINT dbsail_batch',
      release: 'RELEASE SAVEPOINT dbsail_batch',
    }[op]
    await this.query(sql)
  }
  async cancel(): Promise<void> {}
  protected q(name: string) {
    return quote(this.profile.engine, name)
  }
  protected async rows(sql: string, params: Cell[] = []) {
    const r = await this.query(sql, params, 200000)
    if (r.more) throw new Error(tr('元数据量过大，请缩小所选数据库或架构'))
    return r.rows
  }
  protected async scalar(sql: string, params: Cell[] = []) {
    return (await this.rows(sql, params))[0]?.[0]
  }
}

export abstract class InspectorDriver extends Driver {
  async query(): Promise<Grid> {
    throw new Error(tr('此连接仅支持只读浏览，不支持 SQL。'))
  }
  async *stream(): AsyncGenerator<never> {
    throw new Error(tr('此连接不支持 SQL 流式查询。'))
  }
  async ddl(): Promise<string> {
    throw new Error(tr('此连接不支持 SQL 表定义。'))
  }
}
