import { tr } from '../../../shared/i18n'
import type { MongoQuery } from '../../../shared/explore/mongo'

const logical = new Set(['$and', '$or', '$nor'])
const operators = new Set([
  ...logical,
  '$not',
  '$eq',
  '$ne',
  '$in',
  '$nin',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$exists',
  '$type',
  '$all',
  '$elemMatch',
  '$size',
])
const wrappers = new Set([
  '$oid',
  '$numberInt',
  '$numberLong',
  '$numberDouble',
  '$numberDecimal',
  '$date',
  '$binary',
])
function document(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function object(input: string, label: string) {
  let parsed: unknown
  try {
    parsed = JSON.parse(input.trim() || '{}')
  } catch {
    throw new Error(label + tr(' 需要有效的 JSON，请用双引号包围字段名。'))
  }
  if (!document(parsed)) throw new Error(label + tr(' 需要一个 JSON 对象。'))
  return parsed
}
function field(key: string) {
  if (
    !key ||
    key.includes('\0') ||
    key
      .split('.')
      .some(
        (k) => !k || k.startsWith('$') || ['__proto__', 'prototype', 'constructor', '_bsontype'].includes(k),
      )
  )
    throw new Error(tr('无效的 MongoDB 字段路径。'))
}
function literal(key: string, v: unknown) {
  if (key === '$date') {
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(v) && Number.isFinite(Date.parse(v)))
      return
    if (
      document(v) &&
      Object.keys(v).length === 1 &&
      typeof v.$numberLong === 'string' &&
      /^-?\d{1,16}$/.test(v.$numberLong) &&
      Number.isFinite(new Date(Number(v.$numberLong)).getTime())
    )
      return
  } else if (key === '$binary') {
    if (
      document(v) &&
      Object.keys(v).length === 2 &&
      typeof v.base64 === 'string' &&
      typeof v.subType === 'string' &&
      /^[a-f0-9]{2}$/i.test(v.subType) &&
      Buffer.from(v.base64, 'base64').toString('base64') === v.base64
    )
      return
  } else if (typeof v === 'string') {
    if (key === '$oid' && /^[0-9a-f]{24}$/i.test(v)) return
    if (key === '$numberLong' || key === '$numberInt') {
      const bits = key === '$numberLong' ? 64 : 32
      if (/^-?\d{1,19}$/.test(v) && BigInt.asIntN(bits, BigInt(v)) === BigInt(v)) return
    }
    // The driver's canonical EJSON parser checks the actual range of
    // double and decimal values, including infinities and NaN.
    if (
      (key === '$numberDouble' || key === '$numberDecimal') &&
      /^(?:NaN|[+-]?(?:Infinity|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?))$/i.test(v)
    )
      return
  }
  throw new Error(tr('请检查扩展 JSON 中的 ') + key + tr(' 值。'))
}
function validate(value: unknown, depth = 0) {
  if (depth > 24) throw new Error(tr('筛选条件嵌套超过 24 层。'))
  if (Array.isArray(value)) {
    for (const entry of value) validate(entry, depth + 1)
  } else if (document(value)) {
    const entries = Object.entries(value)
    for (const [k, v] of entries) {
      if (k.startsWith('$')) {
        if (depth > 0 && wrappers.has(k)) {
          if (entries.length !== 1) throw new Error(tr('扩展 JSON 类型必须单独使用。'))
          literal(k, v)
          return
        }
        if (!operators.has(k) || (!depth && !logical.has(k)))
          throw new Error(tr('不支持的筛选操作符 ') + k.slice(0, 60))
      } else field(k)
      validate(v, depth + 1)
    }
  } else if (
    typeof value === 'number' &&
    (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
  )
    throw new Error(
      tr('数值超出安全范围。长整数请使用 {"$numberLong":"整数"}，高精度小数请使用 $numberDecimal。'),
    )
}
export function parseMongoQuery(q: Pick<MongoQuery, 'filter' | 'projection' | 'sort'>) {
  const filter = object(q.filter, tr('筛选条件'))
  validate(filter)
  const projection = object(q.projection, tr('字段选择'))
  let include: unknown
  for (const [k, v] of Object.entries(projection)) {
    field(k)
    if (v !== 0 && v !== 1) throw new Error(tr('字段选择只接受 1（显示）或 0（隐藏）。'))
    if (k === '_id') continue
    if (include !== undefined && include !== v)
      throw new Error(tr('字段选择中不能混用显示和隐藏，_id 除外。'))
    include = v
  }
  const sort = object(q.sort, tr('排序')) as Record<string, 1 | -1>
  for (const [k, v] of Object.entries(sort)) {
    field(k)
    if (v !== 1 && v !== -1) throw new Error(tr('排序只接受 1（升序）或 -1（降序）。'))
  }
  // Use a unique final key so equal values don't jump between pages.
  sort._id ??= 1
  if (Object.keys(sort).length > 32) throw new Error(tr('排序字段（含 _id）不能超过 32 个。'))
  return { filter, projection, sort }
}
