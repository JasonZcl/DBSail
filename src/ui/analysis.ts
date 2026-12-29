import { tr } from '../shared/i18n'
import type { SyntaxNode } from '@lezer/common'
import { MSSQL, PLSQL, MariaSQL, MySQL, PostgreSQL, SQLite, SQLDialect } from '@codemirror/lang-sql'
import type { Diagnostic } from '@codemirror/lint'
import { isNonSql, isPg, type Engine, type InspectorEngine, type Table } from '../shared/model'
import { quote } from '../shared/sql'

export const dialects: Record<Exclude<Engine, InspectorEngine>, SQLDialect> = {
  postgres: PostgreSQL,
  firebird: SQLDialect.define({
    ...PostgreSQL.spec,
    keywords:
      PostgreSQL.spec.keywords +
      ' first skip rows returning containing starting plan natural recreate generator computed identity',
    types: PostgreSQL.spec.types + ' decfloat int128 blob',
    doubleQuotedStrings: false,
  }),
  sqlserver: MSSQL,
  oracle: SQLDialect.define({ ...PLSQL.spec, doubleQuotedStrings: false }),
  sqlite: SQLite,
  mysql: MySQL,
  mariadb: MariaSQL,
  tidb: MySQL,
  oceanbase: MySQL,
  seekdb: MySQL,
  cockroachdb: PostgreSQL,
  questdb: SQLDialect.define({
    ...PostgreSQL.spec,
    keywords:
      PostgreSQL.spec.keywords + ' asof splice latest sample align calendar fill partition timestamp wal',
    types: PostgreSQL.spec.types + ' symbol long long256 geohash timestamp_ns varchar string ipv4',
  }),
  duckdb: SQLDialect.define({
    ...PostgreSQL.spec,
    keywords: PostgreSQL.spec.keywords + ' anti asof exclude ilike pivot qualify replace sample semi unpivot',
  }),
  clickhouse: SQLDialect.define({
    keywords: MySQL.spec.keywords + ' array asof final format global prewhere sample settings totals',
    types:
      'bool date date32 datetime datetime64 decimal fixedstring float32 float64 int8 int16 int32 int64 int128 int256 lowcardinality map nullable string tuple uint8 uint16 uint32 uint64 uint128 uint256 uuid',
    identifierQuotes: '"`',
    backslashEscapes: true,
    hashComments: true,
    doubleDollarQuotedStrings: true,
  }),
}
function distance(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 3) return 4
  let prev = Array.from({ length: b.length + 1 }, (_, n) => n)
  for (let i = 0; i < a.length; i++) {
    const row = [i + 1]
    for (let j = 0; j < b.length; j++)
      row.push(Math.min(prev[j + 1] + 1, row[j] + 1, prev[j] + Number(a[i] !== b[j])))
    prev = row
  }
  return prev[b.length]
}
function closest(word: string, names: string[]) {
  if (word.length > 64 || word.length < 2 || names.length > 4000) return
  const value = word.toLowerCase()
  let best = Math.min(3, Math.ceil(word.length / 4)),
    match: string | undefined
  for (const n of names) {
    if (Math.abs(n.length - word.length) > best) continue
    const d = distance(value, n.toLowerCase())
    if (d <= best) {
      best = d
      match = n
    }
  }
  return match
}
function issue(n: SyntaxNode, message: string, word: string, names: string[], e: Engine): Diagnostic {
  const alt = closest(word, names)
  const fix = alt && (e !== 'oracle' && /^[a-z_][a-z0-9_]*$/.test(alt) ? alt : quote(e, alt))
  return {
    from: n.from,
    to: n.to,
    severity: 'warning',
    message: message + (alt ? tr('，是否想用 ') + alt + '？' : tr('。请检查拼写或刷新库结构。')),
    actions: fix
      ? [
          {
            name: tr('替换为 ') + fix,
            apply: (view, from, to) => {
              view.dispatch({ changes: { from, to, insert: fix } })
              view.focus()
            },
          },
        ]
      : undefined,
  }
}
const ident = (n?: SyntaxNode | null) => n?.name === 'Identifier' || n?.name === 'QuotedIdentifier'
const unquote = (s: string) => {
  if (s.startsWith('[') && s.endsWith(']')) return s.slice(1, -1).replaceAll(']]', ']')
  if ((s[0] === '"' || s[0] === '`') && s.endsWith(s[0])) return s.slice(1, -1).replaceAll(s[0] + s[0], s[0])
  return s
}
const identifiers = (node: SyntaxNode) =>
  [...node.getChildren('Identifier'), ...node.getChildren('QuotedIdentifier')].sort((a, b) => a.from - b.from)
// SQL exports can only suggest a destination for a single, named source.
// Ignore comments, strings and nested SELECTs, and keep T-SQL's schema
// separate from the table. An unqualified statement uses the login default.
export function resultSource(
  text: string,
  engine: Engine,
  scope: string,
): { name: string; schema?: string } | undefined {
  if (isNonSql(engine) || !text || text.length > 100000) return
  const statements = dialects[engine].language.parser.parse(text).topNode.getChildren('Statement')
  if (statements.length !== 1) return
  const nodes: SyntaxNode[] = []
  for (let n = statements[0].firstChild; n; n = n.nextSibling) if (!n.name.includes('Comment')) nodes.push(n)
  const raw = (n: SyntaxNode) => text.slice(n.from, n.to)
  const keyword = (n: SyntaxNode) => (n.name === 'Keyword' ? raw(n).toUpperCase() : '')
  if (!nodes.length || keyword(nodes[0]) !== 'SELECT') return
  const from = nodes.findIndex((n) => keyword(n) === 'FROM')
  const token = nodes[from + 1]
  if (from < 0 || !token || nodes[from + 2]?.name === 'Parens') return
  let sources = true
  for (const n of nodes.slice(from + 2)) {
    const word = keyword(n)
    if (n.type.isError || ['JOIN', 'APPLY', 'UNION', 'INTERSECT', 'EXCEPT', 'FROM'].includes(word)) return
    if (['WHERE', 'ORDER', 'GROUP', 'LIMIT', 'OFFSET', 'FETCH', 'HAVING'].includes(word)) sources = false
    if (sources && raw(n) === ',') return
  }
  const parts = ident(token) ? [token] : token.name === 'CompositeIdentifier' ? identifiers(token) : []
  if (!parts.length || parts.length > 2 || token.getChildren('⚠').length) return
  const normalized = (n: SyntaxNode) => {
    if (n.name === 'QuotedIdentifier') return unquote(raw(n))
    return engine === 'oracle' ? raw(n).toUpperCase() : isPg(engine) ? raw(n).toLowerCase() : raw(n)
  }
  const name = normalized(parts.at(-1)!)
  if (!name) return
  if (parts.length === 2) {
    const schema = normalized(parts[0])
    if (engine === 'sqlserver') return { name, schema }
    if (schema !== scope) return
  }
  return { name }
}
// Conservative, statement-scoped name checks. Omit unresolved references in
// nested queries and CTEs, where names are not necessarily catalog objects.
export function analyze(text: string, engine: Engine, tables: Table[]): Diagnostic[] {
  if (isNonSql(engine) || !tables.length || text.length > 100000) return []
  const tree = dialects[engine].language.parser.parse(text)
  const diagnostics: Diagnostic[] = []
  const raw = (n: SyntaxNode) => text.slice(n.from, n.to)
  const name = (n: SyntaxNode) => unquote(raw(n))
  const byName = new Map(tables.map((t) => [t.name.toLowerCase(), t]))
  const created = new Set<string>()
  for (const st of tree.topNode.getChildren('Statement')) {
    if (diagnostics.length > 40) break
    const nodes: SyntaxNode[] = []
    for (let n = st.firstChild; n; n = n.nextSibling) if (!n.name.includes('Comment')) nodes.push(n)
    const keyword = (i: number) => (nodes[i]?.name === 'Keyword' ? raw(nodes[i]).toUpperCase() : '')
    if (keyword(0) === 'CREATE') {
      const first = nodes.find((n) => ident(n))
      if (first) created.add(name(first).toLowerCase())
      continue
    }
    if (!['SELECT', 'UPDATE', 'DELETE', 'INSERT'].includes(keyword(0))) continue
    if (nodes.some((n) => n.name === 'Parens' && /\b(?:select|with)\b/i.test(raw(n)))) continue
    const sources = new Map<string, Table>()
    const ignored = new Set<number>()
    let unqualified = true
    for (let i = 0; i < nodes.length; i++) {
      if (!['FROM', 'JOIN', 'UPDATE', 'INTO'].includes(keyword(i))) continue
      let token = nodes[i + 1]
      if (engine === 'sqlserver' && token?.name === 'CompositeIdentifier') {
        const parts = identifiers(token)
        if (
          parts.length === 2 &&
          tables.some((t) => t.schema?.toLowerCase() === name(parts[0]).toLowerCase())
        )
          token = parts[1]
      }
      if (
        !token ||
        !ident(token) ||
        keyword(i + 1) === 'SELECT' ||
        (keyword(i) !== 'INTO' && nodes[i + 2]?.name === 'Parens')
      ) {
        unqualified = false
        continue
      }
      const key = name(token).toLowerCase()
      ignored.add(token.from)
      const t = byName.get(key)
      if (!t) {
        unqualified = false
        if (
          !created.has(key) &&
          !(engine === 'oracle' && /^(dual$|(?:all|user|dba)_|v\$)/.test(key)) &&
          !key.startsWith('sqlite_') &&
          !key.startsWith('pg_') &&
          diagnostics.length < 40
        )
          diagnostics.push(
            issue(
              token,
              tr('当前架构中没有表或视图 ') + raw(token),
              name(token),
              tables.map((t) => t.name),
              engine,
            ),
          )
        continue
      }
      sources.set(key, t)
      const alias = nodes[i + (keyword(i + 2) === 'AS' ? 3 : 2)]
      if (alias && ident(alias)) {
        sources.set(name(alias).toLowerCase(), t)
        ignored.add(alias.from)
      }
    }
    const distinct = new Set(sources.values())
    const first = [...distinct][0]
    const start = nodes.findIndex((_, i) => keyword(i) === 'FROM')
    const check = (n: SyntaxNode, t: Table) => {
      if (diagnostics.length >= 40) return
      const v = name(n)
      if (
        !t.columns.some((c) => c.name.toLowerCase() === v.toLowerCase()) &&
        !['rowid', '_rowid_', 'oid', 'ctid', 'xmin', 'xmax'].includes(v.toLowerCase())
      )
        diagnostics.push(
          issue(
            n,
            tr('{0} 中没有字段 {1}', t.name, v),
            v,
            t.columns.map((c) => c.name),
            engine,
          ),
        )
    }
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]
      if (ignored.has(n.from)) continue
      if (n.name === 'CompositeIdentifier') {
        const parts = identifiers(n)
        if (parts.length !== 2) continue
        const t = sources.get(name(parts[0]).toLowerCase())
        if (t) check(parts[1], t)
      }
      // Only check a bare column in an unambiguous, single-source SELECT list.
      if (
        unqualified &&
        keyword(0) === 'SELECT' &&
        first &&
        distinct.size === 1 &&
        i < start &&
        (n.name === 'Identifier' || ((engine === 'oracle' || engine === 'sqlserver') && ident(n))) &&
        (i === 1 || raw(nodes[i - 1]) === ',') &&
        (i + 1 === start || raw(nodes[i + 1]) === ',' || keyword(i + 1) === 'AS')
      )
        check(n, first)
    }
  }
  return diagnostics
}
