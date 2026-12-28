import type { MongoCollection, MongoPage, MongoQuery, MongoSelection } from './mongo'
import type { RedisScan, RedisType, RedisDetail } from './redis'
export const engines = [
  'mysql',
  'mariadb',
  'postgres',
  'sqlite',
  'tidb',
  'cockroachdb',
  'clickhouse',
  'duckdb',
  'sqlserver',
  'oracle',
  'oceanbase',
  'seekdb',
  'redis',
  'mongodb',
] as const
export type Engine = (typeof engines)[number]
export const engineNames: Record<Engine, string> = {
  sqlite: 'SQLite',
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  mariadb: 'MariaDB',
  tidb: 'TiDB',
  cockroachdb: 'CockroachDB',
  clickhouse: 'ClickHouse',
  duckdb: 'DuckDB',
  sqlserver: 'SQL Server',
  oracle: 'Oracle',
  oceanbase: 'OceanBase',
  seekdb: 'seekdb',
  redis: 'Redis',
  mongodb: 'MongoDB',
}
export const ports: Record<Engine, number> = {
  sqlite: 0,
  mysql: 3306,
  mariadb: 3306,
  postgres: 5432,
  tidb: 4000,
  cockroachdb: 26257,
  clickhouse: 8123,
  duckdb: 0,
  sqlserver: 1433,
  oracle: 1521,
  oceanbase: 2881,
  seekdb: 2881,
  redis: 6379,
  mongodb: 27017,
}
export const isFileEngine = (e: Engine) => e === 'sqlite' || e === 'duckdb'
export const isPg = (e: Engine) => e === 'postgres' || e === 'cockroachdb'
export const hasSchemas = (e: Engine) => isPg(e) || e === 'sqlserver' || e === 'oracle'
export const isOceanBase = (e: Engine) => e === 'oceanbase' || e === 'seekdb'
export const isMysql = (e: Engine) => e === 'mysql' || e === 'mariadb' || e === 'tidb' || isOceanBase(e)
export const implicitDdl = (e: Engine) => isMysql(e) || e === 'oracle'
export const isNonSql = (e: Engine | undefined): e is 'redis' | 'mongodb' => e === 'redis' || e === 'mongodb'
export const queryOnly = (e: Engine) => e === 'clickhouse' || isNonSql(e)
export const environments = { local: '本地', dev: '开发', test: '测试', prod: '生产' }
export type Environment = keyof typeof environments
export interface TunnelOptions {
  host: string
  port: number
  user: string
  fingerprint: string
  auth: 'password' | 'key' | 'agent'
  keyFile?: string
}
export interface Profile {
  ssh?: TunnelOptions
  authDatabase?: string
  id: string
  name: string
  engine: Engine
  host: string
  port: number
  user: string
  database: string
  schema: string
  file: string
  tls: boolean
  ca: string
  serverKey?: string
  env: Environment
  readOnly: boolean
  color: string
  hasPassword?: boolean
  remembered?: boolean
  demo?: boolean
}
export interface Credentials {
  sshSecret?: string
  profile: Profile
  password?: string
  remember?: boolean
  create?: boolean
}
const users: Partial<Record<Engine, string>> = {
  postgres: 'postgres',
  clickhouse: 'default',
  mysql: 'root',
  mariadb: 'root',
  tidb: 'root',
  seekdb: 'root',
  redis: 'default',
  cockroachdb: 'root',
}
const databases: Partial<Record<Engine, string>> = {
  postgres: 'postgres',
  cockroachdb: 'defaultdb',
  clickhouse: 'default',
  oracle: 'FREEPDB1',
  redis: '0',
  mongodb: 'test',
}
export function blankProfile(engine: Engine): Profile {
  return {
    id: '',
    name: '',
    engine,
    host: isFileEngine(engine) ? '' : '127.0.0.1',
    port: ports[engine],
    ...(engine === 'mongodb' ? { authDatabase: 'admin' } : {}),
    user: users[engine] ?? '',
    database: databases[engine] ?? '',
    schema: isPg(engine) ? 'public' : engine === 'sqlserver' ? 'dbo' : isFileEngine(engine) ? 'main' : '',
    file: '',
    tls: engine === 'sqlserver',
    ca: '',
    env: isFileEngine(engine) ? 'local' : 'dev',
    readOnly: queryOnly(engine),
    color: '#3377F6',
  }
}
export type Cell = string | number | boolean | null
export interface Field {
  origin?: { table: string; column: string; alias?: string }
  name: string
  type: string
  binary?: boolean
}
export interface Column extends Field {
  pk: boolean
  nullable: boolean
  default: string | null
  generated: boolean
  auto: boolean
  comment?: string
}
export interface Ref {
  column: string
  table: string
  target: string
  name?: string
}
export interface IndexDef {
  name: string
  columns: string[]
  unique: boolean
  primary?: boolean
  sql?: string
}
export interface Table {
  name: string
  schema?: string
  kind: 'table' | 'view'
  columns: Column[]
  refs: Ref[]
  indexes: IndexDef[]
  transactional?: boolean
  comment?: string
}
export interface Catalog {
  collections?: MongoCollection[]
  transaction?: boolean
  needsRollback?: boolean
  version: string
  schema: string
  database: string
  tables: Table[]
}
export interface Grid {
  fields: Field[]
  rows: Cell[][]
  affected: number
  notice?: string
  warningCount?: number
  more: boolean
}
export interface QueryResult extends Grid {
  explained?: boolean
  sql: string
  duration: number
  error?: string
  position?: number
}
export interface QueryReply {
  results: QueryResult[]
  transaction: boolean
  schemaChanged: boolean
}
export const operators = {
  contains: '包含',
  eq: '等于',
  ne: '不等于',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  starts: '开头是',
  isnull: '为 NULL',
  notnull: '非 NULL',
}
export type Operator = keyof typeof operators
export interface Filter {
  column: string
  op: Operator
  value: string
}
export interface Browse {
  table: string
  search: string
  filters: Filter[]
  sort?: { column: string; desc: boolean }
  offset: number
  size: number
}
export interface Page extends Grid {
  count: number
  duration: number
  sql: string
}
export interface Change {
  action: 'insert' | 'delete' | 'update'
  original?: Cell[]
  values: Record<string, Cell>
}
export interface Script {
  id: string
  name: string
  sql: string
  updated: number
  owner: string
  shared: boolean
  profileId?: string
}
export interface HistoryEntry {
  id: string
  time: number
  profile: string
  name: string
  sql: string
  error?: string
  duration: number
  count: number
}
export interface Info {
  profiles: Profile[]
  canSavePassword: boolean
  mode: 'desktop' | 'local' | 'team'
  user: string
  version: string
  namespace: string
}
export interface ParamValue {
  name: string
  value: Cell
}
export interface ExecArgs {
  parameters?: ParamValue[]
  sql: string
  maxRows: number
  approved?: boolean
  explain?: boolean
  history?: boolean
  timeout?: number
}
export interface CopyColumn {
  name: string
  type: string
  primary: boolean
  required: boolean
}
export interface Transfer {
  create?: CopyColumn[]
  expected?: number
  source: string
  table: string
  target: string
  destination: string
  mapping: { from: string; to: string }[]
  limit: number
  sourceView?: Browse
}
export type RowMatch = Pick<Transfer, 'source' | 'table' | 'target' | 'destination'>
export interface RowDelta {
  keys: Cell[]
  action: 'insert' | 'update' | 'onlyTarget'
  values: Record<string, Cell>
  original?: Cell[]
}
export interface MatchSummary {
  keys: string[]
  fields: string[]
  insertIssue?: string
  count: { source: number; target: number; same: number; insert: number; update: number; onlyTarget: number }
  changes: RowDelta[]
  limited: boolean
}
export type TxOp = 'begin' | 'commit' | 'rollback'
type Id = { id: string }
export interface Requests {
  init: [undefined, Info]
  save: [Credentials, Profile]
  sibling: [Id & { name: string; database: string; schema: string; remember: boolean }, Profile]
  test: [Credentials, { version: string; databases: string[]; schemas: string[] }]
  remove: [Id, void]
  connect: [Id & { password?: string; sshSecret?: string; resume?: string }, Catalog]
  disconnect: [Id, void]
  catalog: [Id, Catalog]
  mongoFind: [Id & MongoQuery, MongoPage]
  mongoCount: [Id & MongoSelection, number]
  mongoExport: [Id & MongoSelection & { expected: number; name: string }, SavedFile | null]
  mongoIndexes: [Id & { collection: string }, string[]]
  redisScan: [Id & { pattern: string; cursor: string; type?: RedisType }, RedisScan]
  redisRead: [Id & { token: string; cursor: string }, RedisDetail]
  resetDemo: [undefined, Catalog]
  execute: [Id & ExecArgs, QueryReply]
  cancel: [Id & { taskId?: string }, void]
  progress: [Id, TaskProgress | null]
  browse: [Id & Browse, Page]
  apply: [Id & { table: string; changes: Change[] }, number]
  import: [Id & { table: string; columns: string[]; rows: Cell[][]; create?: CopyColumn[] }, number]
  transfer: [Transfer, number]
  compareRows: [RowMatch, MatchSummary]
  exportTable: [
    Id & {
      source: Browse
      columns: string[]
      expected: number
      format: 'csv' | 'json' | 'sql'
      name: string
      safe: boolean
    },
    SavedFile | null,
  ]
  backup: [Id, SavedFile | null]
  restore: [{ profile: Profile; source?: string }, Profile]
  ddl: [Id & { table: string }, string]
  transaction: [Id & { action: TxOp }, boolean]
  library: [undefined, Script[]]
  saveScript: [
    { id?: string; name: string; sql: string; shared: boolean; profileId?: string; updated?: number },
    Script,
  ]
  deleteScript: [Id & { shared: boolean }, void]
  history: [undefined, HistoryEntry[]]
  clearHistory: [undefined, void]
}
export type Method = keyof Requests
export type Params<M extends Method> = Requests[M][0]
export type Output<M extends Method> = Requests[M][1]
export interface ResponsePacket {
  ok: boolean
  data?: unknown
  error?: string
  code?: string
  connection?: string
  ticket?: string
  resume?: string
}
export type NativeAction =
  | 'choose-duckdb'
  | 'create-duckdb'
  | 'minimize'
  | 'maximize'
  | 'close'
  | 'choose-file'
  | 'choose-key'
  | 'create-file'
  | 'open-web'
  | 'quit'
export interface Native {
  request(method: Method, payload: unknown): Promise<ResponsePacket>
  action(name: NativeAction): Promise<string | undefined>
  onClose(fn: () => void): () => void
}
export const MAX_BATCH = 20000
export const MAX_QUERY = 50000
export const MAX_BYTES = 24 * 1024 * 1024
export const MAX_SQL = 1_000_000
export const DEMO_ID = 'sail-demo'
export const VERSION = '0.4.0'
// A cross-connection transfer uses one read cursor and bounded batches.
export interface SavedFile {
  notice?: string
  name: string
  rows?: number
  bytes: number
  token?: string
}
export const MAX_TRANSFER = 10_000_000
export type TaskProgress = {
  taskId: string
  kind: 'transfer' | 'export' | 'backup' | 'compare' | 'dump'
  done: number
  total?: number
  phase: 'reading' | 'writing' | 'finishing' | 'cancelling'
  started: number
}
