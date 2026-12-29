import { hasSchemas, isMysql, type Profile, type Table, type ViewEvidence } from '../shared/model'
import { sourceId } from '../shared/connectionScope'
import { referencedTables, referenceLimit, type SqlReference } from './analysis'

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
  const matches: string[] = []
  let partial = evidence.partial || (evidence.mode === 'sql' && knownViews.size > evidence.items.length)
  let start = performance.now()
  for (const item of evidence.items) {
    if (aborted()) return
    if (!knownViews.has(item.name)) {
      partial = true
      continue
    }
    if (item.name === table.name) continue
    if (evidence.mode === 'catalog') matches.push(item.name)
    else if (!item.sql || item.sql.length > referenceLimit) partial = true
    else if (
      referencedTables(item.sql, target.engine).some((ref) => matchesTable(target, table, target, ref))
    )
      matches.push(item.name)
    if (performance.now() - start > 10) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      start = performance.now()
    }
  }
  return { matches: [...new Set(matches)], partial, mode: evidence.mode }
}
