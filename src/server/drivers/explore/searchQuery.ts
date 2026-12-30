import { tr } from '../../../shared/i18n'
import type { SearchSelection, SearchSchema } from '../../../shared/explore/types'

// Only a single local index or one wildcard expression is accepted.
// A browser cannot supply a URL, endpoint, remote cluster or list of indices.
export function indexName(name: string, pattern = false) {
  if (
    !name ||
    name.length > 255 ||
    !/^[\p{L}\p{N}_.@*-]+$/u.test(name) ||
    /^[_\-.]/.test(name) ||
    (!pattern && name.includes('*'))
  )
    throw new Error(tr('请使用单个普通索引名，连接范围可用 * 通配。不支持系统索引和跨集群检索。'))
  return encodeURIComponent(name)
}

export function parseExact(text: string): unknown {
  return JSON.parse(text, (_key, value, ctx) =>
    typeof value === 'number' && ctx.source && String(value) !== ctx.source
      ? JSON.rawJSON(ctx.source)
      : value,
  )
}
const object = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x) && !JSON.isRawJSON(x)
const primitive = (v: unknown) => ['string', 'number', 'boolean'].includes(typeof v) || JSON.isRawJSON(v)
const field = (v: unknown) => typeof v === 'string' && !!v && v.length <= 512 && !/[\u0000-\u001f]/.test(v)
function reject(): never {
  throw new Error(
    tr(
      '查询 DSL 格式无效或使用了未支持的选项。只填写 query 内的条件，不可包含脚本、外部查找或其他请求参数。',
    ),
  )
}
function checkClause(node: unknown, depth = 0): void {
  if (depth > 12 || !object(node) || Object.keys(node).length !== 1) reject()
  const [op, body] = Object.entries(node)[0]
  if (!object(body)) reject()
  if (op === 'match_all' && !Object.keys(body).length) return
  if (op === 'bool') {
    for (const [key, value] of Object.entries(body)) {
      if (key === 'minimum_should_match' && primitive(value)) continue
      if (!['must', 'must_not', 'should', 'filter'].includes(key)) reject()
      for (const child of Array.isArray(value) ? value : [value]) checkClause(child, depth + 1)
    }
    return
  }
  if (op === 'nested') {
    if (
      !field(body.path) ||
      Object.keys(body).some((k) => !['path', 'query', 'score_mode'].includes(k)) ||
      (body.score_mode !== undefined && typeof body.score_mode !== 'string')
    )
      reject()
    return checkClause(body.query, depth + 1)
  }
  if (op === 'multi_match' || op === 'simple_query_string') {
    if (
      typeof body.query !== 'string' ||
      Object.entries(body).some(([k, v]) =>
        k === 'fields'
          ? !Array.isArray(v) || !v.every(field)
          : !['query', 'type', 'operator', 'default_operator', 'minimum_should_match'].includes(k) ||
            !primitive(v),
      )
    )
      reject()
    return
  }
  if (Object.keys(body).length !== 1) reject()
  const [key, value] = Object.entries(body)[0]
  if (!field(key)) reject()
  if (op === 'exists' && key === 'field' && field(value)) return
  if (op === 'terms' || (op === 'ids' && key === 'values')) {
    if (Array.isArray(value) && value.length > 0 && value.every(primitive)) return
    reject()
  }
  if (op === 'range') {
    if (
      object(value) &&
      Object.entries(value).length &&
      Object.entries(value).every(
        ([k, v]) => ['gte', 'gt', 'lt', 'lte', 'format', 'time_zone'].includes(k) && primitive(v),
      )
    )
      return
    reject()
  }
  if (['term', 'match', 'match_phrase', 'prefix', 'wildcard', 'match_phrase_prefix'].includes(op)) {
    if (primitive(value)) return
    if (
      object(value) &&
      Object.keys(value).length &&
      Object.entries(value).every(
        ([k, v]) =>
          [
            'query',
            'value',
            'boost',
            'operator',
            'case_insensitive',
            'minimum_should_match',
            'slop',
          ].includes(k) && primitive(v),
      )
    )
      return
  }
  reject()
}
export function indexQuery(args: SearchSelection) {
  const s = args.query.trim()
  if (!s) return { match_all: {} }
  if (args.mode === 'text') return { simple_query_string: { query: s, default_operator: 'and' } }
  let parsed: unknown
  try {
    parsed = parseExact(s)
  } catch {
    throw new Error(tr('查询 DSL 需要有效的 JSON。'))
  }
  if (object(parsed) && Object.keys(parsed).length === 1 && Object.hasOwn(parsed, 'query'))
    parsed = parsed.query
  checkClause(parsed)
  return parsed
}
export function readMappings(raw: unknown): SearchSchema {
  const out: SearchSchema = { fields: [], more: false }
  const seen = new Set<string>()
  function visit(fields: unknown, prefix: string, depth: number, parent?: string) {
    if (!object(fields)) return
    for (const [name, entry] of Object.entries(fields)) {
      if (depth > 24 || out.fields.length >= 3000) {
        out.more = true
        return
      }
      if (!object(entry)) continue
      const full = prefix + name
      if (full.length > 512) {
        out.more = true
        continue
      }
      const type = typeof entry.type === 'string' ? entry.type : 'object'
      if (!seen.has(full)) {
        seen.add(full)
        out.fields.push({
          name: full,
          type,
          source: parent || (type === 'alias' && typeof entry.path === 'string' ? entry.path : undefined),
          format: typeof entry.format === 'string' ? entry.format.slice(0, 256) : undefined,
        })
      }
      visit(entry.properties, full + '.', depth + 1)
      visit(entry.fields, full + '.', depth + 1, parent || full)
    }
  }
  if (object(raw))
    for (const data of Object.values(raw))
      if (object(data) && object(data.mappings)) visit(data.mappings.properties, '', 0)
  return out
}
