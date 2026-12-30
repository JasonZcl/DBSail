import {
  hasSchemas,
  isMysql,
  type Profile,
  type Table,
  type ViewEvidence,
  type ViewNode,
} from '../../shared/model'
import { viewPaths, nodeKey } from '../../shared/catalog/viewPaths'
import { sourceId } from '../../shared/connections/connectionScope'
import { referencedTables, referenceLimit, type SqlReference } from '../query/analysis'

export function matchesTable(
  target: Profile,
  table: Pick<Table, 'name' | 'catalog'>,
  origin: Profile,
  ref: SqlReference,
) {
  const engine = origin.engine
  if (sourceId(target.id) !== sourceId(origin.id) || target.engine !== engine) return false
  const same = (a: string, b: string) =>
    a === b || ((engine === 'sqlite' || engine === 'duckdb') && a.toLowerCase() === b.toLowerCase())
  if (!same(ref.name, table.name)) return false
  if (isMysql(engine) || engine === 'clickhouse') return (ref.schema ?? origin.database) === target.database
  if (hasSchemas(engine) && engine !== 'duckdb')
    return (
      (ref.catalog ?? origin.database) === target.database && (ref.schema ?? origin.schema) === target.schema
    )
  if (ref.catalog && (!table.catalog || !same(ref.catalog, table.catalog))) return false
  if (engine === 'duckdb' && !ref.schema && !same(origin.schema, target.schema)) return false
  if (ref.schema && !same(ref.schema, target.schema)) return false
  return true
}

export interface ReferenceDocument {
  profile: Profile
  sql: string
  title: string
  tab?: string
  script?: string
}
export interface Usage {
  doc: ReferenceDocument
  from: number
  to: number
  line: number
  before: string
  text: string
  after: string
}
export const usageLimit = 300
export async function searchUsages(
  target: Profile,
  table: Pick<Table, 'name' | 'catalog'>,
  docs: ReferenceDocument[],
  aborted: () => boolean,
) {
  const matches: Usage[] = []
  let skipped = 0
  let start = performance.now()
  for (const doc of docs) {
    if (aborted()) return
    const { sql, profile } = doc
    if (sql.length > referenceLimit) {
      skipped++
      continue
    }
    const refs = referencedTables(sql, profile.engine)
    let line = 1,
      offset = 0
    for (const ref of refs) {
      if (!matchesTable(target, table, profile, ref)) continue
      if (matches.length >= usageLimit) return { matches, skipped, more: true }
      const { from, to } = ref
      while (offset < from) {
        if (sql[offset] === '\n') line++
        offset++
      }
      const left = Math.max(from - 60, sql.lastIndexOf('\n', from) + 1)
      const eol = sql.indexOf('\n', to)
      const right = Math.min(to + 90, eol < 0 ? sql.length : eol)
      matches.push({
        doc,
        from,
        to,
        line,
        before: sql.slice(left, from).trimStart(),
        text: sql.slice(from, to),
        after: sql.slice(to, right).trimEnd(),
      })
    }
    if (performance.now() - start > 10) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      start = performance.now()
    }
  }
  return { matches, skipped, more: false }
}

export async function viewUsages(
  target: Profile,
  table: Pick<Table, 'name' | 'catalog'>,
  evidence: ViewEvidence,
  knownViews: ReadonlySet<string>,
  aborted: () => boolean,
) {
  const schema = target.schema || ''
  const matches: ViewNode[][] = []
  let partial = evidence.partial
  if (evidence.mode === 'catalog') {
    const seen = new Set<string>()
    for (const item of evidence.items) {
      if (aborted()) return
      if (!item.path && !knownViews.has(item.name)) {
        partial = true
        continue
      }
      const path = item.path ?? [{ schema, name: item.name }]
      const last = path.at(-1)
      if (!last || (last.schema === schema && last.name === table.name) || seen.has(nodeKey(last))) continue
      seen.add(nodeKey(last))
      matches.push(path)
    }
    return { matches, partial, mode: evidence.mode }
  }

  // Parse each bounded definition at most once. Only collect edges that
  // stay in the same database and schema as this set of SQL definitions.
  partial ||= knownViews.size > evidence.items.length
  const key = (v: ViewNode) =>
    target.engine === 'sqlite' || target.engine === 'duckdb' ? v.name.toLowerCase() : v.name
  const links = new Map<string, ViewNode[]>()
  let start = performance.now()
  for (const item of evidence.items) {
    if (aborted()) return
    if (!knownViews.has(item.name) || !item.sql || item.sql.length > referenceLimit) {
      partial = true
      continue
    }
    const refs = new Set<string>()
    for (const ref of referencedTables(item.sql, target.engine)) {
      if (!matchesTable(target, { ...table, name: ref.name }, target, ref)) continue
      refs.add(key({ schema, name: ref.name }))
    }
    for (const parent of refs) {
      const views = links.get(parent) ?? []
      views.push({ schema, name: item.name })
      links.set(parent, views)
    }
    if (performance.now() - start > 10) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      start = performance.now()
    }
  }
  const result = await viewPaths(
    { schema, name: table.name },
    async (sources) => ({
      edges: sources.flatMap((from) => (links.get(key(from)) ?? []).map((to) => ({ from, to }))),
    }),
    key,
    aborted,
  )
  if (aborted()) return
  return { matches: result.paths, partial: partial || result.partial, mode: evidence.mode }
}
