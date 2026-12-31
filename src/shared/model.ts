import manifest from '../../package.json' with { type: 'json' }
import { tr } from './i18n'
import type { Membership, WorkspaceRequests } from './workspace'
import type { MetricList, MetricQuery, MetricResult } from './explore/metrics'
import type { GraphCatalog, GraphResult, SearchPage, SearchSelection, SearchSchema } from './explore/types'
import type { MongoCollection, MongoPage, MongoQuery, MongoSelection } from './explore/mongo'
import type { RedisScan, RedisType, RedisDetail } from './explore/redis'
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
  'elasticsearch',
  'opensearch',
  'neo4j',
  'questdb',
  'firebird',
  'prometheus',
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
  elasticsearch: 'Elasticsearch',
  opensearch: 'OpenSearch',
  neo4j: 'Neo4j',
  questdb: 'QuestDB',
  firebird: 'Firebird',
  prometheus: 'Prometheus',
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
  elasticsearch: 9200,
  opensearch: 9200,
  neo4j: 7687,
  questdb: 8812,
  firebird: 3050,
  prometheus: 9090,
}
export const isFileEngine = (e: Engine) => e === 'sqlite' || e === 'duckdb'
export const isPg = (e: Engine) => e === 'postgres' || e === 'cockroachdb'
export const hasSchemas = (e: Engine) => isPg(e) || e === 'sqlserver' || e === 'oracle' || e === 'duckdb'
export const isOceanBase = (e: Engine) => e === 'oceanbase' || e === 'seekdb'
export const isMysql = (e: Engine) => e === 'mysql' || e === 'mariadb' || e === 'tidb' || isOceanBase(e)
export const implicitDdl = (e: Engine) => isMysql(e) || e === 'oracle'
export type SearchEngine = 'elasticsearch' | 'opensearch'
export type InspectorEngine = 'redis' | 'mongodb' | 'neo4j' | 'prometheus' | SearchEngine
export const isSearch = (e: Engine | undefined): e is SearchEngine =>
  e === 'elasticsearch' || e === 'opensearch'
export const isNonSql = (e: Engine | undefined): e is InspectorEngine =>
  e === 'redis' || e === 'mongodb' || e === 'neo4j' || e === 'prometheus' || isSearch(e)
export const queryOnly = (e: Engine) => e === 'clickhouse' || e === 'questdb' || isNonSql(e)
export const inspectorNames: Record<InspectorEngine, string> = {
  get redis() {
    return tr('键浏览器')
  },
  get mongodb() {
    return tr('文档浏览器')
  },
  get elasticsearch() {
    return tr('索引浏览器')
  },
  get opensearch() {
    return tr('索引浏览器')
  },
  get prometheus() {
    return tr('指标浏览器')
  },
  get neo4j() {
    return tr('图浏览器')
  },
}
export const canSwitchDatabase = (e: Engine) =>
  e !== 'sqlite' && !isSearch(e) && e !== 'questdb' && e !== 'firebird' && e !== 'prometheus'
export const environments = {
  get local() {
    return tr('本地')
  },
  get dev() {
    return tr('开发')
  },
  get test() {
    return tr('测试')
  },
  get prod() {
    return tr('生产')
  },
}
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
  group?: string
  pinned?: boolean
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
  managed?: 'desktop' | 'team'
  binding?: string
  managedSSH?: TunnelOptions['auth']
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
  neo4j: 'neo4j',
  questdb: 'admin',
  cockroachdb: 'root',
}
const databases: Partial<Record<Engine, string>> = {
  postgres: 'postgres',
  cockroachdb: 'defaultdb',
  clickhouse: 'default',
  oracle: 'FREEPDB1',
  redis: '0',
  mongodb: 'test',
  elasticsearch: '*',
  opensearch: '*',
  neo4j: 'neo4j',
  questdb: 'qdb',
  prometheus: '/',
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
    tls: engine === 'sqlserver' || isSearch(engine),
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
  // Keep the object and its DDL navigable even when its fields cannot be
  // read. Some servers omit the fields without returning a diagnostic.
  columnError?: string | true
  materialized?: 'populated' | 'unpopulated'
  catalog?: string
  name: string
  schema?: string
  kind: 'table' | 'view'
  columns: Column[]
  refs: Ref[]
  indexes: IndexDef[]
  transactional?: boolean
  comment?: string
}
export interface SchemaSummary {
  unloaded?: boolean
  name: string
  tables: number
  views: number
}
export type ObjectKind = 'table' | 'view' | 'column'
export interface ObjectQuery {
  term: string
  kind: ObjectKind | 'all'
  exact: boolean
  limit: number
  offset?: number
  owner?: string
  schemas?: string[]
}
export interface ObjectHit {
  schema: string
  table: string
  name: string
  kind: ObjectKind
}
export const supportsViewUsage = (engine: Engine) =>
  ['sqlite', 'duckdb', 'postgres', 'mysql', 'mariadb'].includes(engine)
export interface ViewNode {
  name: string
  schema: string
  materialized?: boolean
}
export interface ViewEvidence {
  mode: 'catalog' | 'sql'
  items: { name: string; sql?: string; path?: ViewNode[] }[]
  partial: boolean
}
export interface ObjectMatches {
  items: ObjectHit[]
  more: boolean
}
export interface DatabaseDirectory {
  limited?: boolean
  databases: string[]
  schemaStats: SchemaSummary[]
}
export interface Catalog {
  // SQL Server resolves handwritten unqualified SQL against the login's schema.
  defaultSchema?: string
  // Logical DuckDB catalog, which can differ from the file name.
  catalog?: string
  directory?: DatabaseDirectory
  collections?: MongoCollection[]
  indices?: string[]
  indexKinds?: Record<string, 'index' | 'alias' | 'stream'>
  metrics?: MetricList
  graph?: GraphCatalog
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
  get contains() {
    return tr('包含')
  },
  get eq() {
    return tr('等于')
  },
  get ne() {
    return tr('不等于')
  },
  get gt() {
    return tr('大于')
  },
  get gte() {
    return tr('大于等于')
  },
  get lt() {
    return tr('小于')
  },
  get lte() {
    return tr('小于等于')
  },
  get starts() {
    return tr('开头是')
  },
  get isnull() {
    return tr('为 NULL')
  },
  get notnull() {
    return tr('非 NULL')
  },
}
export type Operator = keyof typeof operators
export interface Filter {
  column: string
  op: Operator
  value: string
}
export const MAX_SORT_COLUMNS = 25
export interface SortColumn {
  column: string
  desc: boolean
}
export interface Browse {
  table: string
  search: string
  filters: Filter[]
  // A single key remains valid for existing clients and saved table views.
  sort?: SortColumn | SortColumn[]
  offset: number
  size: number
}
export const sortColumns = (sort: Browse['sort']): SortColumn[] =>
  !sort ? [] : Array.isArray(sort) ? sort : [sort]
export interface Page extends Grid {
  editLayout?: string
  count: number
  duration: number
  sql: string
}
export type RowKey = [string, Cell][]
export interface Change {
  action: 'insert' | 'delete' | 'update'
  original?: Cell[]
  values: Record<string, Cell>
}
export interface SqlTemplate {
  id: string
  name: string
  trigger: string
  sql: string
  engine?: Engine
  updated: number
}
export type TemplateDraft = Omit<SqlTemplate, 'id' | 'updated'> & Partial<Pick<SqlTemplate, 'id' | 'updated'>>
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
export type WebCommand = 'merge' | 'status' | 'start' | 'stop' | 'open' | 'sync' | 'independent'
export interface WebStatus {
  running: boolean
  linked: boolean
  origin?: string
  connected: number
  transactions: number
  busy: boolean
  legacy: number
  merged?: { added: number; duplicates: number; skipped: number }
}
export interface ProfileUpdate {
  membership?: Membership
  sessionId?: string
  revision: string
  profiles?: Profile[]
  versions?: Record<string, string>
}
export interface Info {
  publicShares?: boolean
  linked?: boolean
  membership?: Membership
  sessionId?: string
  revision?: string
  desktop?: { system: string; arch: string; release: string; electron: string; node: string }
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
export interface WriteConfirmation {
  confirmedTarget?: string
}
export interface ExecArgs extends WriteConfirmation {
  requestReview?: boolean
  object?: string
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
export interface Transfer extends WriteConfirmation {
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
export interface Requests extends WorkspaceRequests {
  init: [undefined, Info]
  syncProfiles: [{ revision: string; sessionId?: string }, ProfileUpdate]
  organize: [Id & { group?: string; pinned?: boolean }, Profile]
  importProfiles: [{ file: string }, Profile[]]
  save: [Credentials, Profile]
  sibling: [Id & { name: string; database: string; schema: string; remember: boolean }, Profile]
  test: [
    Credentials,
    { version: string; databases: string[]; schemas: string[]; schemaStats?: SchemaSummary[] },
  ]
  remove: [Id, void]
  searchObjects: [Id & { database: string; search: ObjectQuery }, ObjectMatches]
  pgBrowse: [
    Id & { database: string; schema?: string; auto?: boolean; search?: ObjectQuery },
    { directory: DatabaseDirectory; catalog?: Catalog; matches?: ObjectMatches },
  ]
  connect: [Id & { password?: string; sshSecret?: string; resume?: string }, Catalog]
  disconnect: [Id, void]
  catalog: [Id, Catalog]
  viewUsage: [Id & { table: string; trace?: boolean; schemas?: string[] }, ViewEvidence]
  indexSchema: [Id & { index: string }, SearchSchema]
  indexSearch: [Id & SearchSelection & { size: number; cursor?: string }, SearchPage]
  indexExport: [Id & SearchSelection & { expected: number; name: string }, SavedFile | null]
  metricQuery: [Id & MetricQuery, MetricResult]
  metricLabels: [Id & { metric: string; label?: string }, MetricList]
  graphQuery: [Id & { cypher: string; parameters: string; limit: number }, GraphResult]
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
  findValue: [
    Id & { table: string; text: string; column?: string },
    import('./catalog/catalogTools').ValueMatch,
  ]
  browse: [Id & Browse, Page]
  reviewRows: [Id & { table: string; keys: RowKey[]; layout: string }, (Cell[] | null)[]]
  apply: [Id & WriteConfirmation & { table: string; changes: Change[]; layout?: string }, number]
  beginImport: [
    Id & WriteConfirmation & { table: string; columns: string[]; create?: CopyColumn[]; expected: number },
    { token: string },
  ]
  importBatch: [Id & { token: string; offset: number; rows: Cell[][] }, number]
  finishImport: [Id & { token: string; offset: number }, number]
  abortImport: [Id & { token: string }, void]
  import: [
    Id & WriteConfirmation & { table: string; columns: string[]; rows: Cell[][]; create?: CopyColumn[] },
    number,
  ]
  transfer: [Transfer, number]
  compareRows: [RowMatch, MatchSummary]
  exportTable: [
    Id & {
      source: Browse
      columns: string[]
      expected: number
      format: 'csv' | 'tsv' | 'json' | 'jsonl' | 'sql'
      name: string
      safe: boolean
    },
    SavedFile | null,
  ]
  backup: [Id, SavedFile | null]
  restore: [{ profile: Profile; source?: string }, Profile]
  ddl: [Id & { table: string }, string]
  transaction: [Id & WriteConfirmation & { action: TxOp }, boolean]
  templates: [undefined, SqlTemplate[]]
  saveTemplate: [TemplateDraft, SqlTemplate[]]
  deleteTemplate: [Pick<SqlTemplate, 'id' | 'updated'>, SqlTemplate[]]
  library: [undefined, Script[]]
  saveScript: [
    { id?: string; name: string; sql: string; shared: boolean; profileId?: string; updated?: number },
    Script,
  ]
  deleteScript: [Id & { shared: boolean }, void]
  history: [undefined, HistoryEntry[]]
  clearHistory: [undefined, void]
  removeHistory: [{ ids: string[] }, HistoryEntry[]]
}
export type Method = keyof Requests
export type Params<M extends Method> = Requests[M][0]
export type Output<M extends Method> = Requests[M][1]
export interface ResponsePacket {
  changeIndex?: number
  versions?: Record<string, string>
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
  | 'open-data-directory'
  | 'quit'
export interface Native {
  web(command: WebCommand): Promise<WebStatus>
  request(
    method: Method,
    payload: unknown,
    language: import('./i18n').Language,
    versions?: Record<string, string>,
  ): Promise<ResponsePacket>
  appearance(language: import('./i18n').Language, theme: import('./i18n').Theme): Promise<void>
  onCommand(fn: (command: 'settings' | 'help') => void): () => void
  action(name: NativeAction): Promise<string | undefined>
  onClose(fn: () => void): () => void
}
export const MAX_BATCH = 20000
export const MAX_QUERY = 50000
export const MAX_BYTES = 24 * 1024 * 1024
export const MAX_SQL = 1_000_000
export const DEMO_ID = 'sail-demo'
export const VERSION = manifest.version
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
  kind: 'import' | 'transfer' | 'export' | 'backup' | 'compare' | 'dump'
  done: number
  total?: number
  phase: 'reading' | 'writing' | 'finishing' | 'cancelling'
  started: number
}
