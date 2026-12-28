import type { SyntaxNode } from '@lezer/common'
import { MariaSQL, MySQL, PostgreSQL, SQLite, SQLDialect } from '@codemirror/lang-sql'
import type { Diagnostic } from '@codemirror/lint'
import type { Engine, Table } from '../shared/model'
import { quote } from '../shared/sql'

export const dialects: Record<Engine, SQLDialect> = {
  postgres: PostgreSQL,
  sqlite: SQLite,
  mysql: MySQL,
  mariadb: MariaSQL,
  tidb: MySQL,
  cockroachdb: PostgreSQL,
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
  const fix = alt && (/^[a-z_][a-z0-9_]*$/.test(alt) ? alt : quote(e, alt))
  return {
    from: n.from,
    to: n.to,
    severity: 'warning',
    message: message + (alt ? '，是否想用 ' + alt + '？' : '。请检查拼写或刷新库结构。'),
    actions: fix
      ? [
          {
            name: '替换为 ' + fix,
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
const unquote = (s: string) =>
  s
    .replace(/^["`]|["`]$/g, '')
    .replaceAll('""', '"')
    .replaceAll('``', '`')
// Conservative, statement-scoped name checks. Omit unresolved references in
// nested queries and CTEs, where names are not necessarily catalog objects.
export function analyze(text: string, engine: Engine, tables: Table[]): Diagnostic[] {
  if (!tables.length || text.length > 100000) return []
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
      const token = nodes[i + 1]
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
          !key.startsWith('sqlite_') &&
          !key.startsWith('pg_') &&
          diagnostics.length < 40
        )
          diagnostics.push(
            issue(
              token,
              '当前架构中没有表或视图 ' + raw(token),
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
            `${t.name} 中没有字段 ${v}`,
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
        const parts = n.getChildren('Identifier')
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
        n.name === 'Identifier' &&
        (i === 1 || raw(nodes[i - 1]) === ',') &&
        (i + 1 === start || raw(nodes[i + 1]) === ',' || keyword(i + 1) === 'AS')
      )
        check(n, first)
    }
  }
  return diagnostics
}
