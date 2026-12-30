import type { Engine, Table, Cell, Filter, Field } from '../model'
import { type SqlScope, quote, isBinary, tableName, limitSelect } from './statements'

export type Relation = {
  from: string
  to: string
  constraint: string
  pairs: { column: string; target: string }[]
}

export function relations(tables: Table[]): Relation[] {
  const byName = new Map(tables.map((t) => [t.name, t]))
  const all: Relation[] = []
  for (const table of tables) {
    const group = new Map<string, Relation>()
    for (const [index, r] of table.refs.entries()) {
      const target = byName.get(r.table)
      if (!target) continue
      const key = JSON.stringify([r.table, r.name ?? index])
      let relation = group.get(key)
      if (!relation) {
        relation = { from: table.name, to: r.table, constraint: r.name ?? '', pairs: [] }
        group.set(key, relation)
      }
      const pk =
        target.indexes.find((i) => i.primary)?.columns ??
        target.columns.filter((c) => c.pk).map((c) => c.name)
      relation.pairs.push({ column: r.column, target: r.target || pk[relation.pairs.length] })
    }
    for (const link of group.values()) {
      if (link.pairs.every((p) => !!p.column && !!p.target)) all.push(link)
    }
  }
  return all
}
export function joinCondition(r: Relation, left: string, right: string, engine?: Engine) {
  const q = (s: string) => (engine ? quote(engine, s) : s)
  return r.pairs.map((p) => q(left) + '.' + q(p.column) + ' = ' + q(right) + '.' + q(p.target)).join(' AND ')
}
export function relationQuery(engine: Engine, r: Relation, schema?: SqlScope) {
  const q = (s: string) => tableName(engine, s, schema)
  const as = engine === 'oracle' ? ' ' : ' AS '
  const condition =
    engine === 'oracle' ? joinCondition(r, 'A', 'B', engine) : joinCondition(r, 'a', 'b', engine)
  return (
    limitSelect(
      engine,
      `SELECT a.*, b.*\nFROM ${q(r.from)}${as}a\nJOIN ${q(r.to)}${as}b\n  ON ${condition}`,
      100,
      '\n',
    ) + ';'
  )
}

export interface RowLink {
  reverse: boolean
  table: string
  constraint: string
  filters: Filter[]
}
// An incomplete composite predicate can point at unrelated rows. Offer a
// destination only when every key part can be bound in the destination grid.
export function rowLinks(tables: Table[], table: Table, column: string, row: Cell[]): RowLink[] {
  const links: RowLink[] = []
  const byName = new Map(tables.map((t) => [t.name, t]))
  for (const rel of relations(tables)) {
    if (rel.pairs.length > 25) continue
    for (const reverse of [false, true]) {
      const here = reverse ? rel.to : rel.from,
        there = reverse ? rel.from : rel.to
      if (here !== table.name || !rel.pairs.some((p) => (reverse ? p.target : p.column) === column)) continue
      const filters: Filter[] = []
      for (const p of rel.pairs) {
        const index = table.columns.findIndex((c) => c.name === (reverse ? p.target : p.column))
        const col = byName.get(there)?.columns.find((c) => c.name === (reverse ? p.column : p.target))
        const value = row[index]
        if (
          !col ||
          value == null ||
          index < 0 ||
          String(value).length > 8192 ||
          isBinary(table.columns[index].type) ||
          isBinary(col.type)
        )
          break
        filters.push({ column: col.name, op: 'eq', value: String(value) })
      }
      if (filters.length === rel.pairs.length)
        links.push({ reverse, table: there, filters, constraint: rel.constraint })
    }
  }
  return links.sort((a, b) => Number(a.reverse) - Number(b.reverse))
}

// Only use driver-supplied origin metadata. A result alias such as
// COUNT(*) AS id must never be treated as a table's primary key.
export function resultOrigin(tables: Table[], fields: Field[], row: Cell[], j: number) {
  const field = fields[j],
    origin = field?.origin
  if (!origin) return
  const table = tables.find((t) => t.name === origin.table)
  const column = table?.columns.find((c) => c.name === origin.column)
  if (!table || !column) return
  const projected = table.columns.map((c) => {
    const positions: number[] = []
    fields.forEach((f, i) => {
      if (f.origin?.table === table.name && f.origin.column === c.name && f.origin.alias === origin.alias)
        positions.push(i)
    })
    if (positions.length !== 1 || fields[positions[0]].binary || isBinary(c.type)) return null
    return row[positions[0]] ?? null
  })
  const keys = table.columns.map((c, i) => ({ c, i })).filter(({ c }) => c.pk)
  const complete =
    keys.length > 0 &&
    keys.length <= 25 &&
    keys.every(({ i }) => projected[i] !== null && String(projected[i]).length <= 8192)
  const primary: Filter[] = complete
    ? keys.map(({ c, i }) => ({ column: c.name, op: 'eq', value: String(projected[i]) }))
    : []
  const v = row[j]
  const same: Filter[] =
    !field.binary && !isBinary(column.type) && v !== undefined && String(v).length <= 8192
      ? [{ column: column.name, op: v === null ? 'isnull' : 'eq', value: v === null ? '' : String(v) }]
      : []
  return { table, column, primary, same, projected }
}
