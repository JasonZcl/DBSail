import type { Catalog, ObjectQuery, ObjectHit, ObjectMatches } from './model'

// File and single-database drivers already have the whole visible catalog.
export function searchCatalog(catalog: Catalog, q: ObjectQuery): ObjectMatches {
  const term = q.term.toLowerCase()
  const test = (s: string) => (q.exact ? s.toLowerCase() === term : s.toLowerCase().includes(term))
  const items: ObjectHit[] = []
  const { schema, tables } = catalog
  if (q.kind !== 'column')
    for (const t of tables) {
      if ((q.kind === 'all' || q.kind === t.kind) && test(t.name))
        items.push({ schema, table: t.name, name: t.name, kind: t.kind })
      if (items.length > q.limit) break
    }
  if (q.kind === 'all' || q.kind === 'column')
    outer: for (const t of tables) {
      for (const c of t.columns) {
        if (items.length > q.limit) break outer
        if (test(c.name)) items.push({ schema, table: t.name, name: c.name, kind: 'column' })
      }
    }
  return { items: items.slice(0, q.limit), more: items.length > q.limit }
}
