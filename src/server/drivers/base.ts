import type { Tunnel } from '../ssh'
import type { Cell, Grid, Profile, Table, Catalog, Column } from '../../shared/model'
import { MAX_BYTES } from '../../shared/model'
import { quote } from '../../shared/sql'

export type Probe = { version: string; databases: string[]; schemas: string[] }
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
      if (!grid.rows.length) throw new Error('单行超过结果大小限制，请减少所选字段')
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
  abstract open(testOnly?: boolean): Promise<void>
  abstract close(): Promise<void>
  abstract probe(): Promise<Probe>
  abstract query(sql: string, params?: Cell[], max?: number): Promise<Grid>
  abstract stream(sql: string, params: Cell[]): AsyncGenerator<unknown[]>
  abstract catalog(): Promise<Catalog>
  abstract ddl(t: Table): Promise<string>
  async cancel(): Promise<void> {}
  protected q(name: string) {
    return quote(this.profile.engine, name)
  }
  protected async rows(sql: string, params: Cell[] = []) {
    const r = await this.query(sql, params, 200000)
    if (r.more) throw new Error('元数据量过大，请缩小所选数据库或架构')
    return r.rows
  }
  protected async scalar(sql: string, params: Cell[] = []) {
    return (await this.rows(sql, params))[0]?.[0]
  }
}
