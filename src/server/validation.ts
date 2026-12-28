import { z } from 'zod'
import { mongoQueryLimit, mongoPageLimit } from '../shared/mongo'
import { redisTypes } from '../shared/redis'
import { engines, MAX_BATCH, MAX_TRANSFER, MAX_QUERY, MAX_SQL, operators, type Method } from '../shared/model'

const str = z.string().max(512)
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
const identity = z.object({ id })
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
const creds = z.object({
  sshSecret: z.string().max(8192).optional(),
  profile: z.object({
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
const changes = z.object({
  action: z.enum(['insert', 'update', 'delete']),
  original: z.array(cell).optional(),
  values: z.record(str, cell),
})
const filter = z.object({ column: nonempty, op: z.enum(Object.keys(operators)), value: z.string().max(8192) })
const browse = table.extend({
  search: z.string().max(4096),
  filters: z.array(filter).max(25),
  sort: z.object({ column: nonempty, desc: z.boolean() }).optional(),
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
const empty = z.nullish(z.never())
export const validators: Record<Method, z.ZodType> = {
  init: empty,
  remove: identity,
  save: creds,
  test: creds,
  connect: identity.extend({
    password: z.string().max(8192).optional(),
    sshSecret: z.string().max(8192).optional(),
    resume: z.uuid().optional(),
  }),
  disconnect: identity,
  sibling: identity
    .extend({
      name: str.trim().min(1),
      database: str.trim().min(1),
      schema: str.trim(),
      remember: z.boolean(),
    })
    .strict(),
  catalog: identity,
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
  apply: table.extend({ changes: z.array(changes).min(1).max(1000) }),
  import: table.extend({
    create,
    columns: z.array(nonempty).min(1),
    rows: z.array(z.array(cell)).min(1).max(MAX_BATCH),
  }),
  exportTable: identity.extend({
    source: browse.omit({ id: true }),
    columns: z.array(nonempty).min(1).max(1000),
    expected: z.number().int().min(1).max(MAX_TRANSFER),
    format: z.enum(['csv', 'json', 'sql']),
    name: nonempty,
    safe: z.boolean(),
  }),
  backup: identity,
  restore: z.object({
    profile: creds.shape.profile.extend({ id: z.literal(''), engine: z.enum(['sqlite', 'duckdb']) }),
    source: file.optional(),
  }),
  compareRows: z.object({ source: id, table: nonempty, target: id, destination: nonempty }),
  transfer: z.object({
    source: id,
    table: nonempty,
    target: id,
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
  transaction: identity.extend({ action: z.enum(['begin', 'commit', 'rollback']) }),
  library: empty,
  history: empty,
  clearHistory: empty,
  saveScript: z.object({
    id: id.optional(),
    name: z.string().trim().min(1).max(120),
    sql: z.string().trim().min(1).max(MAX_SQL),
    shared: z.boolean(),
    profileId: id.optional(),
    updated: z.number().optional(),
  }),
  deleteScript: identity.extend({ shared: z.boolean() }),
}
export function validate(name: unknown, args: unknown) {
  if (typeof name !== 'string' || !Object.hasOwn(validators, name)) throw new Error('不支持的操作')
  const r = validators[name as Method].safeParse(args)
  if (!r.success)
    throw new Error(
      '参数无效：' +
        r.error.issues
          .map((v) => v.path.join('.') + ' ' + v.message)
          .slice(0, 3)
          .join('，'),
    )
  return r.data
}
