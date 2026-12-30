import { tr } from '../../../shared/i18n'
import {
  int,
  isInt,
  isDate,
  isDateTime,
  isDuration,
  isTime,
  isLocalDateTime,
  isLocalTime,
  isNode,
  isRelationship,
  isPath,
  isPoint,
} from 'neo4j-driver'
import type { GraphEdge, GraphNode } from '../../../shared/explore/types'
import type { Cell } from '../../../shared/model'

// This lexical check rejects unsupported commands before they reach the
// server. The final authority for the query type is Neo4j's own EXPLAIN.
export function readCypher(input: string) {
  const text = input.trim().replace(/;\s*$/, '')
  const words: string[] = []
  const invalid = () =>
    new Error(
      tr('仅支持单条只读 Cypher 查询，例如 MATCH (n) RETURN n LIMIT 50。不能写入、调用过程或加载外部资源。'),
    )
  for (let i = 0; i < text.length;) {
    const c = text[i]
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && !/[\r\n]/.test(text[i])) i++
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end < 0) throw invalid()
      i = end + 2
    } else if (c === "'" || c === '"' || c === '`') {
      i++
      let closed = false
      while (i < text.length) {
        if (c !== '`' && text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i++] !== c) continue
        if (text[i] === c) {
          i++
          continue
        }
        closed = true
        break
      }
      if (!closed) throw invalid()
    } else if (/[a-zA-Z_]/.test(c)) {
      const begin = i++
      while (i < text.length && /[a-zA-Z_0-9]/.test(text[i])) i++
      if (text[begin - 1] !== '.' && text[begin - 1] !== '$') words.push(text.slice(begin, i).toUpperCase())
    } else {
      if (c === ';' || c === '\\' || c === '\0') throw invalid()
      i++
    }
  }
  if (
    !['MATCH', 'OPTIONAL', 'RETURN', 'WITH', 'UNWIND'].includes(words[0]) ||
    words.some((w) =>
      [
        'CREATE',
        'MERGE',
        'SET',
        'DELETE',
        'INSERT',
        'REMOVE',
        'DROP',
        'ALTER',
        'DETACH',
        'FOREACH',
        'LOAD',
        'CALL',
        'USE',
        'SHOW',
        'GRANT',
        'REVOKE',
        'DENY',
        'TERMINATE',
        'START',
        'STOP',
        'PROFILE',
        'EXPLAIN',
        'CYPHER',
        'TRANSACTIONS',
      ].includes(w),
    )
  )
    throw invalid()
  return text
}

export function graphParameters(raw: string): Record<string, unknown> {
  let data
  try {
    data = JSON.parse(raw.trim() || '{}', (key, value, ctx) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new Error()
      if (typeof value === 'number') {
        if (ctx.source && /^-?\d+$/.test(ctx.source)) {
          const n = BigInt(ctx.source)
          if (n < -(1n << 63n) || n >= 1n << 63n) throw new Error()
          return int(ctx.source)
        }
        if (!Number.isFinite(value)) throw new Error()
      }
      return value
    })
  } catch {
    throw new Error(tr('参数必须是有效的 JSON 对象，整数需在 64 位有符号范围内。'))
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || isInt(data))
    throw new Error(tr('请使用 JSON 对象传入参数，例如 {"name":"DBSail"}。'))
  const check = (v: unknown, depth: number) => {
    if (depth > 24) throw new Error(tr('参数嵌套层级过多。'))
    if (v && typeof v === 'object' && !isInt(v)) for (const x of Object.values(v)) check(x, depth + 1)
  }
  check(data, 0)
  return data
}

export class GraphValues {
  readonly nodes = new Map<string, GraphNode>()
  readonly edges = new Map<string, GraphEdge>()
  private bytes = 0
  clipped = false
  private save<T extends GraphNode | GraphEdge>(map: Map<string, T>, value: T, max: number) {
    if (map.has(value.id)) return
    if (map.size >= max || this.bytes + value.json.length > 2_000_000) {
      this.clipped = true
      return
    }
    map.set(value.id, value)
    this.bytes += value.json.length
  }
  cell(v: unknown): Cell {
    const value = this.convert(v)
    return value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
      ? value
      : JSON.stringify(value)
  }
  private convert(value: unknown, depth = 0): unknown {
    if (depth > 32) throw new Error(tr('图属性嵌套层级过多，请缩小返回范围。'))
    const next = (v: unknown) => this.convert(v, depth + 1)
    if (value === null || value === undefined) return null
    if (isInt(value)) return value.inSafeRange() ? value.toNumber() : value.toString()
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
    if (typeof value !== 'object') return value
    if (
      isDate(value) ||
      isTime(value) ||
      isLocalTime(value) ||
      isDateTime(value) ||
      isLocalDateTime(value) ||
      isDuration(value) ||
      isPoint(value)
    )
      return value.toString()
    if (ArrayBuffer.isView(value))
      return { base64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') }
    if (Array.isArray(value)) return value.map(next)
    if (isNode(value)) {
      const { elementId: id, labels } = value
      const properties = next(value.properties) as Record<string, unknown>
      const title = ['name', 'title', 'label', 'id', 'code']
        .map((k) => properties[k])
        .find((v) => typeof v === 'string' || typeof v === 'number')
      const result = { id, labels, properties }
      this.save(
        this.nodes,
        { id, labels, title: String(title ?? labels[0] ?? id).slice(0, 120), json: JSON.stringify(result) },
        150,
      )
      return result
    }
    if (isRelationship(value)) {
      const { elementId: id, startNodeElementId: from, endNodeElementId: to, type } = value
      const result = { id, from, to, type, properties: next(value.properties) }
      this.save(this.edges, { id, from, to, type, json: JSON.stringify(result) }, 250)
      return result
    }
    if (isPath(value))
      return [next(value.start), ...value.segments.flatMap((s) => [next(s.relationship), next(s.end)])]
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, next(v)]))
  }
}
