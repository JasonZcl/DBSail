import type { Table } from '../../shared/model'
import { quote, tableName } from '../../shared/sql/statements'
import { relations } from '../../shared/sql/joins'

// Structure reference assembled from the same visible metadata as the
// designer. Avoid requiring Oracle XDB or elevated metadata privileges.
export function tableDefinition(
  engine: 'sqlserver' | 'oracle' | 'firebird',
  table: Table,
  tables: Table[],
  schema: string,
) {
  const q = (s: string) => quote(engine, s)
  const name = tableName(engine, table.name, schema)
  const defs = table.columns.map((c) => {
    const key = q(c.name)
    if (engine === 'firebird' && c.generated && !c.auto && c.default)
      return key + ' COMPUTED BY (' + c.default + ')'
    if (c.generated && !c.auto && c.default)
      return (
        key + (engine === 'oracle' ? ' GENERATED ALWAYS AS (' + c.default + ') VIRTUAL' : ' AS ' + c.default)
      )
    const base = key + ' ' + c.type
    const required = c.nullable ? '' : ' NOT NULL'
    const value = c.default ? ' DEFAULT ' + c.default : ''
    if (engine === 'oracle' || engine === 'firebird')
      return (
        base +
        (c.auto ? ' GENERATED ' + (c.generated ? 'ALWAYS' : 'BY DEFAULT') + ' AS IDENTITY' : value) +
        required
      )
    return base + (c.auto ? ' IDENTITY' : '') + (required || ' NULL') + value
  })
  const pk =
    table.indexes.find((i) => i.primary)?.columns ?? table.columns.filter((c) => c.pk).map((c) => c.name)
  if (pk.length) defs.push('PRIMARY KEY (' + pk.map(q).join(', ') + ')')
  for (const r of relations(tables).filter((r) => r.from === table.name)) {
    const source = r.pairs.map((c) => q(c.column)).join(', ')
    const target = r.pairs.map((c) => q(c.target)).join(', ')
    defs.push(
      'FOREIGN KEY (' + source + ') REFERENCES ' + tableName(engine, r.to, schema) + ' (' + target + ')',
    )
  }
  const indexes = table.indexes
    .filter((i) => !i.primary && i.columns.every((n) => table.columns.some((c) => c.name === n)))
    .map(
      (i) =>
        'CREATE ' +
        (i.unique ? 'UNIQUE ' : '') +
        'INDEX ' +
        q(i.name) +
        ' ON ' +
        name +
        ' (' +
        i.columns.map(q).join(', ') +
        ');',
    )
  return ['CREATE TABLE ' + name + ' (\n  ' + defs.join(',\n  ') + '\n);', ...indexes].join('\n')
}
