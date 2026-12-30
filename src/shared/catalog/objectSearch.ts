import type { Catalog, ObjectQuery, ObjectHit, ObjectMatches } from '../model'

// File and single-database drivers already have the whole visible catalog.
// Scan in rank order to avoid building and sorting an array of all matching columns.
export function searchCatalog(catalog: Catalog, q: ObjectQuery): ObjectMatches {
  const term = q.term.toLowerCase()
  const owner = q.owner?.toLowerCase()
  const items: ObjectHit[] = []
  const { schema, tables } = catalog
  if (q.schemas && !q.schemas.includes(schema)) return { items, more: false }
  let skip = q.offset ?? 0
  function rank(name: string) {
    const value = name.toLowerCase()
    if (value === term) return 0
    if (q.exact) return -1
    return value.startsWith(term) ? 1 : value.includes(term) ? 2 : -1
  }
  function add(table: string, name: string, kind: ObjectHit['kind']) {
    if (skip > 0) skip--
    else if (items.length === q.limit) return true
    else items.push({ schema, table, name, kind })
    return false
  }
  for (let r = 0; r <= (q.exact ? 0 : 2); r++) {
    if (q.kind !== 'column') {
      for (const t of tables)
        if ((q.kind === 'all' || q.kind === t.kind) && rank(t.name) === r && add(t.name, t.name, t.kind))
          return { items, more: true }
    }
    if (q.kind === 'all' || q.kind === 'column') {
      for (const t of tables) {
        if (owner) {
          const value = t.name.toLowerCase()
          if (q.exact ? value !== owner : !value.includes(owner)) continue
        }
        for (const c of t.columns)
          if (rank(c.name) === r && add(t.name, c.name, 'column')) return { items, more: true }
      }
    }
  }
  return { items, more: false }
}
