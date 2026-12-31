import { roles } from '../shared/workspace'
import { templateSize, triggerPattern } from '../shared/sql/templates'
import { validSessionId } from '../shared/connections/connectionScope'
import { tr } from '../shared/i18n'
import { z } from 'zod'
import { mongoQueryLimit, mongoPageLimit } from '../shared/explore/mongo'
import { redisTypes } from '../shared/explore/redis'
import { validLabel, metricRanges } from '../shared/explore/metrics'
import {
  engines,
  MAX_BATCH,
  MAX_TRANSFER,
  MAX_QUERY,
  MAX_SQL,
  MAX_SORT_COLUMNS,
  operators,
  type Method,
} from '../shared/model'

const str = z.string().max(512)
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
const sourceOnly = z.object({ id })
const sessionId = z.string().refine(validSessionId)
const identity = z.object({ id: sessionId })
const confirmedTarget = z.string().min(1).max(32768).optional()
const cell = z.union([z.string(), z.number(), z.boolean(), z.null()])
const nonempty = str.min(1)
const file = z
  .string()
  .max(4096)
  .refine((s) => !s.includes('\0'))
const pem = z.string().trim().max(64000)
const tunnel = z.object({
  host: nonempty.trim().min(1),
  port: z.number().int().min(1).max(65535),
  user: nonempty.trim().min(1),
  fingerprint: str.trim(),
  auth: z.enum(['password', 'key', 'agent']),
  keyFile: file.optional(),
})
const group = z
  .string()
  .trim()
  .max(48)
  .regex(/^[^\u0000-\u001f]*$/)
const creds = z.object({
  sshSecret: z.string().max(8192).optional(),
  profile: z.object({
    group: group.optional(),
    pinned: z.boolean().optional(),
    id: z.union([id, z.literal('')]),
    name: str,
    engine: z.enum(engines),
    host: str,
    port: z.number().int().min(0).max(65535),
    user: str,
    database: str,
    authDatabase: str.optional(),
    schema: str,
    file,
    tls: z.boolean(),
    ca: pem,
    serverKey: pem.optional(),
    ssh: tunnel.optional(),
    env: z.enum(['local', 'dev', 'test', 'prod']),
    readOnly: z.boolean(),
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
  }),
  password: z.string().max(8192).optional(),
  remember: z.boolean().optional(),
  create: z.boolean().optional(),
})
const create = z
  .array(z.object({ name: nonempty, type: nonempty, primary: z.boolean(), required: z.boolean() }))
  .min(1)
  .max(1000)
  .optional()
const table = identity.extend({ table: nonempty })
// Column names are data. Object-backed schema parsers can silently omit a
// column named "__proto__". Validate name/value pairs and rebuild own fields.
const keyValue = z.tuple([nonempty, cell])
const distinctNames = (pairs: [string, unknown][]) =>
  new Set(pairs.map(([name]) => name)).size === pairs.length
const changeFields = z.preprocess(
  (raw) => (raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw) : raw),
  z
    .array(keyValue)
    .refine(distinctNames)
    .transform((items) => Object.fromEntries(items)),
)
const layout = z
  .string()
  .min(1)
  .max(4 * 1024 * 1024)
const changes = z.object({
  action: z.enum(['insert', 'update', 'delete']),
  original: z.array(cell).optional(),
  values: changeFields,
})
const filter = z.object({ column: nonempty, op: z.enum(Object.keys(operators)), value: z.string().max(8192) })
const sortColumn = z.object({ column: nonempty, desc: z.boolean() })
const sortList = z
  .array(sortColumn)
  .min(1)
  .max(MAX_SORT_COLUMNS)
  .refine((items) => new Set(items.map((item) => item.column)).size === items.length, {
    error: () => tr('排序字段不能重复。'),
  })
const browse = table.extend({
  search: z.string().max(4096),
  filters: z.array(filter).max(25),
  sort: z.union([sortColumn, sortList]).optional(),
  offset: z.number().int().min(0),
  size: z.number().int().min(1).max(MAX_QUERY),
})
const mongoSelection = identity
  .extend({
    collection: nonempty,
    filter: z.string().max(mongoQueryLimit),
    sort: z.string().max(mongoQueryLimit),
    projection: z.string().max(mongoQueryLimit),
  })
  .strict()
const searchField = nonempty.regex(/^[^\u0000-\u001f]+$/)
const indexSelection = identity
  .extend({
    index: nonempty.max(255),
    mode: z.enum(['text', 'dsl']),
    query: z.string().max(32768),
    fields: z.array(searchField).max(200),
    sort: z.object({ field: searchField, desc: z.boolean() }).strict().optional(),
  })
  .strict()
const catalogName = str.min(1).refine((s) => !s.includes('\0'))
const searchTerm = str
  .trim()
  .min(1)
  .refine((s) => !s.includes('\0'))
const objectQuery = z
  .object({
    term: searchTerm,
    kind: z.enum(['all', 'table', 'view', 'column']),
    exact: z.boolean(),
    limit: z.number().int().min(1).max(300),
    offset: z.number().int().min(0).max(2147483647).optional(),
    owner: searchTerm.optional(),
    schemas: z.array(catalogName).min(1).max(512).optional(),
  })
  .strict()
  .refine((s) => !s.owner || s.kind === 'column')
const empty = z.nullish(z.never())
const member = z.string().regex(/^[\p{L}\d_-]{1,40}$/u)
const edited = z.number().int().positive()
const account = z.object({ name: member })
const reportData = z
  .object({
    title: z.string().trim().min(1).max(100),
    note: z.string().trim().max(500),
    chart: z.enum(['table', 'bar', 'line', 'metric']),
    label: z.number().int().min(0),
    metric: z.number().int().min(0),
    fields: z.array(z.string().max(512)).min(1).max(60),
    rows: z.array(z.array(cell).max(60)).min(1).max(500),
    more: z.boolean(),
  })
  .strict()
  .refine(
    (d) =>
      d.rows.every((r) => r.length === d.fields.length) &&
      d.metric < d.fields.length &&
      d.label < d.fields.length,
  )
export const validators: Record<Method, z.ZodType> = {
  init: empty,
  reports: empty,
  saveReport: z.object({ id: z.uuid().optional(), updated: edited.optional(), data: reportData }).strict(),
  removeReport: z.object({ id: z.uuid(), updated: edited }).strict(),
  shareReport: z
    .object({
      minutes: z.union([z.literal(10), z.literal(60), z.literal(1440), z.literal(10080)]),
      membersOnly: z.boolean(),
      data: reportData,
    })
    .strict(),
  revokeShare: z.object({ id: z.uuid() }).strict(),
  teamOverview: empty,
  teamAccount: z.union([
    account.extend({ action: z.enum(['create', 'role']), role: z.enum(roles) }).strict(),
    account.extend({ action: z.enum(['enable', 'disable', 'rotate']) }).strict(),
  ]),
  teamPublish: z
    .object({
      source: id,
      audience: z.array(member).max(500),
      useLogin: z.boolean(),
      updated: edited.optional(),
    })
    .strict(),
  teamRevoke: z.object({ id, updated: edited }).strict(),
  teamReview: z
    .object({
      id: z.uuid(),
      action: z.enum(['approve', 'deny', 'cancel']),
      comment: z.string().trim().max(300),
    })
    .strict(),
  teamAudit: z
    .object({
      before: edited.optional(),
      actor: member.optional(),
      search: z.string().trim().max(120).optional(),
      status: z.enum(['ok', 'error', 'blocked', 'pending']).optional(),
    })
    .strict(),
  syncProfiles: z.object({ revision: z.string().max(160), sessionId: z.uuid().optional() }).strict(),
  remove: sourceOnly,
  organize: sourceOnly.extend({ group: group.optional(), pinned: z.boolean().optional() }).strict(),
  importProfiles: z.object({ file: z.string().max(2 * 1024 * 1024) }).strict(),
  save: creds,
  test: creds,
  connect: identity.extend({
    password: z.string().max(8192).optional(),
    sshSecret: z.string().max(8192).optional(),
    resume: z.uuid().optional(),
  }),
  disconnect: identity,
  searchObjects: sourceOnly.extend({ database: catalogName, search: objectQuery }).strict(),
  pgBrowse: sourceOnly
    .extend({
      database: catalogName,
      schema: catalogName.optional(),
      auto: z.boolean().optional(),
      search: objectQuery.optional(),
    })
    .strict(),
  sibling: sourceOnly
    .extend({
      name: str.trim().min(1),
      database: str.trim().min(1),
      schema: str.trim(),
      remember: z.boolean(),
    })
    .strict(),
  catalog: identity,
  findValue: table.extend({ text: z.string().min(1).max(512), column: nonempty.optional() }).strict(),
  indexSchema: identity.extend({ index: nonempty.max(255) }).strict(),
  indexSearch: indexSelection
    .extend({ size: z.number().int().min(1).max(200), cursor: z.uuid().optional() })
    .strict(),
  indexExport: indexSelection
    .extend({ expected: z.number().int().min(1).max(MAX_TRANSFER), name: nonempty.trim().min(1) })
    .strict(),
  metricQuery: identity
    .extend({
      query: z.string().trim().min(1).max(32768),
      seconds: z
        .number()
        .int()
        .refine((n) => metricRanges.some((r) => r === n)),
      end: z.number().int().min(0).max(253402300799).optional(),
    })
    .strict(),
  metricLabels: identity
    .extend({ metric: z.string().min(1).max(4096), label: nonempty.regex(validLabel).optional() })
    .strict(),
  graphQuery: identity
    .extend({
      cypher: z.string().trim().min(1).max(65536),
      parameters: z.string().max(65536),
      limit: z.number().int().min(1).max(1000),
    })
    .strict(),
  mongoCount: mongoSelection,
  mongoExport: mongoSelection
    .extend({ expected: z.number().int().min(1).max(MAX_TRANSFER), name: nonempty.trim().min(1) })
    .strict(),
  mongoFind: mongoSelection
    .extend({
      offset: z.number().int().min(0).max(2147483647),
      size: z.number().int().min(1).max(mongoPageLimit),
    })
    .strict(),
  mongoIndexes: identity.extend({ collection: nonempty }).strict(),
  redisScan: identity
    .extend({
      pattern: str,
      cursor: z.string().regex(/^(?:0|[1-9]\d{0,19})$/),
      type: z.enum(redisTypes).optional(),
    })
    .strict(),
  redisRead: identity
    .extend({
      token: z
        .string()
        .max(43691)
        .regex(/^[A-Za-z0-9_-]*$/),
      cursor: z.string().regex(/^(?:0|[1-9]\d{0,19})(?:-\d{1,20})?$/),
    })
    .strict(),
  resetDemo: empty,
  execute: identity.extend({
    requestReview: z.boolean().optional(),
    confirmedTarget,
    object: nonempty.optional(),
    sql: z.string().min(1).max(MAX_SQL),
    maxRows: z.number().int().min(1).max(MAX_QUERY),
    parameters: z
      .array(z.object({ name: z.string().regex(/^[a-z_]\w{0,79}$/i), value: cell }))
      .max(100)
      .optional(),
    approved: z.boolean().optional(),
    explain: z.boolean().optional(),
    history: z.boolean().optional(),
    timeout: z.number().int().min(1).max(3600).optional(),
  }),
  cancel: identity.extend({ taskId: z.string().uuid().optional() }),
  progress: identity,
  browse,
  reviewRows: table
    .extend({
      keys: z.array(z.array(keyValue).min(1).max(512).refine(distinctNames)).min(1).max(1000),
      layout,
    })
    .strict(),
  apply: table.extend({
    confirmedTarget,
    changes: z.array(changes).min(1).max(1000),
    layout: layout.optional(),
  }),
  beginImport: table
    .extend({
      confirmedTarget,
      create,
      columns: z.array(nonempty).min(1).max(1000),
      expected: z.number().int().min(1).max(MAX_TRANSFER),
    })
    .strict(),
  importBatch: identity
    .extend({
      token: z.uuid(),
      offset: z.number().int().min(0).max(MAX_TRANSFER),
      rows: z.array(z.array(cell).min(1).max(1000)).min(1).max(1000),
    })
    .strict(),
  finishImport: identity
    .extend({ token: z.uuid(), offset: z.number().int().min(1).max(MAX_TRANSFER) })
    .strict(),
  abortImport: identity.extend({ token: z.uuid() }).strict(),
  import: table.extend({
    confirmedTarget,
    create,
    columns: z.array(nonempty).min(1),
    rows: z.array(z.array(cell)).min(1).max(MAX_BATCH),
  }),
  exportTable: identity.extend({
    source: browse.omit({ id: true }),
    columns: z.array(nonempty).min(1).max(1000),
    expected: z.number().int().min(1).max(MAX_TRANSFER),
    format: z.enum(['csv', 'tsv', 'json', 'jsonl', 'sql']),
    name: nonempty,
    safe: z.boolean(),
  }),
  backup: identity,
  restore: z.object({
    profile: creds.shape.profile.extend({ id: z.literal(''), engine: z.enum(['sqlite', 'duckdb']) }),
    source: file.optional(),
  }),
  compareRows: z.object({ source: sessionId, table: nonempty, target: sessionId, destination: nonempty }),
  transfer: z.object({
    confirmedTarget,
    source: sessionId,
    table: nonempty,
    target: sessionId,
    destination: nonempty,
    mapping: z
      .array(z.object({ from: nonempty, to: nonempty }))
      .min(1)
      .max(1000),
    sourceView: browse.omit({ id: true }).optional(),
    limit: z.number().int().min(1).max(MAX_TRANSFER),
    create,
    expected: z.number().int().min(1).max(MAX_TRANSFER).optional(),
  }),
  ddl: table,
  viewUsage: table
    .extend({
      table: catalogName,
      trace: z.boolean().optional(),
      schemas: z.array(catalogName).max(4096).optional(),
    })
    .strict(),
  transaction: identity.extend({ confirmedTarget, action: z.enum(['begin', 'commit', 'rollback']) }),
  templates: empty,
  saveTemplate: z
    .object({
      id: id.optional(),
      updated: z.number().int().positive().optional(),
      name: z.string().trim().min(1).max(80),
      trigger: z.string().trim().regex(triggerPattern),
      sql: z
        .string()
        .max(templateSize)
        .refine((s) => !!s.trim() && !s.includes('\0')),
      engine: z.enum(engines).optional(),
    })
    .strict()
    .refine((t) => !!t.id === !!t.updated),
  deleteTemplate: sourceOnly.extend({ updated: z.number().int().positive() }).strict(),
  library: empty,
  history: empty,
  clearHistory: empty,
  removeHistory: z.object({ ids: z.array(id).min(1).max(300) }),
  saveScript: z.object({
    id: id.optional(),
    name: z.string().trim().min(1).max(120),
    sql: z.string().trim().min(1).max(MAX_SQL),
    shared: z.boolean(),
    profileId: sessionId.optional(),
    updated: z.number().optional(),
  }),
  deleteScript: sourceOnly.extend({ shared: z.boolean() }),
}
export function validate(name: unknown, args: unknown) {
  if (typeof name !== 'string' || !Object.hasOwn(validators, name)) throw new Error(tr('不支持的操作'))
  const r = validators[name as Method].safeParse(args)
  if (!r.success)
    throw new Error(
      tr('参数无效：') +
        r.error.issues
          .map((v) => v.path.join('.') + ' ' + v.message)
          .slice(0, 3)
          .join('，'),
    )
  return r.data
}
