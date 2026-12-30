import { tr } from '../../shared/i18n'
import type { SyntaxNode } from '@lezer/common'
import { MSSQL, PLSQL, MariaSQL, MySQL, PostgreSQL, SQLite, SQLDialect } from '@codemirror/lang-sql'
import type { Diagnostic } from '@codemirror/lint'
import { isNonSql, isPg, isMysql, type Engine, type InspectorEngine, type Table } from '../../shared/model'
import { quote, type SqlScope } from '../../shared/sql/statements'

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

// The SQL grammar can split doubled quotes in a delimited identifier into
// adjacent nodes. Keep offsets and read all actual names from the original SQL.
function parseScript(text: string, engine: Exclude<Engine, InspectorEngine>) {
  const { parser } = dialects[engine].language
  const tree = parser.parse(text)
  if (!/""|``|\]\]/.test(text)) return tree
  let masked: string[] | undefined
  tree.iterate({
    enter: ({ name, to }) => {
      const end = text[to - 1]
      if (name !== 'QuotedIdentifier' || !['"', '`', ']'].includes(end) || text[to] !== end) return
      masked ??= text.split('')
      masked[to - 1] = masked[to] = '_'
      for (let i = to + 1; i < text.length; i++) {
        if (text[i] !== end) continue
        if (text[i + 1] !== end) break
        masked[i] = masked[++i] = '_'
      }
    },
  })
  return masked ? parser.parse(masked.join('')) : tree
}
const relationParts = (token: SyntaxNode) =>
  ident(token)
    ? [token]
    : token.name === 'CompositeIdentifier' && !token.getChildren('⚠').length
      ? identifiers(token)
      : []
function objectName(text: string, token: SyntaxNode, engine: Engine) {
  const raw = text.slice(token.from, token.to)
  if (token.name === 'QuotedIdentifier') return unquote(raw)
  if (isPg(engine)) return raw.toLowerCase()
  if (engine === 'oracle' || engine === 'firebird') return raw.toUpperCase()
  return raw
}
function relation(text: string, token: SyntaxNode, engine: Engine): SqlReference | undefined {
  const parts = relationParts(token)
  if (
    !parts.length ||
    parts.length > 3 ||
    (parts.length === 3 && engine !== 'sqlserver' && engine !== 'duckdb')
  )
    return
  const names = parts.map((n) => objectName(text, n, engine))
  if (names.some((n) => !n)) return
  const ref: SqlReference = { name: names.at(-1)! }
  if (parts.length >= 2) ref.schema = names.at(-2)
  if (parts.length === 3) ref.catalog = names[0]
  return ref
}
export interface SqlReference {
  catalog?: string
  name: string
  schema?: string
  alias?: string
}
interface SqlReferences {
  items: SqlReference[]
  hit?: SqlReference & { from: number; to: number }
}
type ReferenceSite = { ref: SqlReference; token: SyntaxNode; alias?: SyntaxNode; operation: string }
function blockReferences(text: string, engine: Engine, block: SyntaxNode, inherited?: ReadonlySet<string>) {
  const nodes: SyntaxNode[] = []
  for (let n = block.firstChild; n; n = n.nextSibling)
    if (!n.name.includes('Comment') && n.name !== '(' && n.name !== ')') nodes.push(n)
  const keyword = (i: number) =>
    nodes[i]?.name === 'Keyword' ? text.slice(nodes[i].from, nodes[i].to).toUpperCase() : ''
  const refs: ReferenceSite[] = []
  const normal = (value: string) =>
    ['sqlite', 'duckdb', 'sqlserver'].includes(engine) ? value.toLowerCase() : value
  let ctes = inherited
  const withIndex =
    keyword(0) === 'WITH'
      ? 0
      : keyword(0) === 'CREATE'
        ? nodes.findIndex((_, i) => i > 0 && keyword(i) === 'WITH' && keyword(i - 1) === 'AS')
        : -1
  if (withIndex >= 0) {
    const names = new Set(ctes)
    let i = withIndex + (keyword(withIndex + 1) === 'RECURSIVE' ? 2 : 1)
    while (ident(nodes[i])) {
      names.add(normal(objectName(text, nodes[i++], engine)))
      if (nodes[i]?.name === 'Parens') i++
      if (keyword(i++) !== 'AS') break
      if (keyword(i) === 'NOT') i++
      if (keyword(i) === 'MATERIALIZED') i++
      if (nodes[i++]?.name !== 'Parens' || !nodes[i] || text.slice(nodes[i].from, nodes[i].to) !== ',') break
      i++
    }
    ctes = names
  }
  let list = false
  const selectInto = ['INSERT', 'MERGE', 'REPLACE', 'UPSERT'].includes(keyword(0))
  for (let i = 0; i < nodes.length; i++) {
    const op = keyword(i)
    if (['WHERE', 'ORDER', 'GROUP', 'SET', 'LIMIT', 'RETURNING', 'UNION', 'HAVING', 'ON'].includes(op))
      list = false
    if (op === 'FROM') list = true
    const comma = list && nodes[i].name === 'Punctuation' && text[nodes[i].from] === ','
    if (!comma && !['FROM', 'JOIN', 'UPDATE', 'INTO', 'REFERENCES'].includes(op)) continue
    if (op === 'INTO' && !selectInto && keyword(0) !== 'WITH') continue
    const start = i + (keyword(i + 1) === 'ONLY' ? 2 : 1)
    const token = nodes[start]
    if (!token || (!['INTO', 'REFERENCES'].includes(op) && nodes[start + 1]?.name === 'Parens')) continue
    const ref = relation(text, token, engine)
    if (!ref || (!ref.schema && ctes?.has(normal(ref.name)))) continue
    const next = nodes[start + (keyword(start + 1) === 'AS' ? 2 : 1)]
    const alias = next && ident(next) ? next : undefined
    if (alias) ref.alias = objectName(text, alias, engine)
    refs.push({ ref, token, alias, operation: comma ? 'FROM' : op })
  }
  return { nodes, refs, ctes }
}

export const referenceLimit = 100000
// Work only with SQL already visible to the user. A relationship is a
// parsed relation token, never a match in a comment or string literal.
export function referencedTables(text: string, engine: Engine) {
  const sites: (SqlReference & { from: number; to: number; operation: string })[] = []
  if (isNonSql(engine) || !text || text.length > referenceLimit) return sites
  const visit = (node: SyntaxNode, depth: number, scope?: ReadonlySet<string>) => {
    if (depth > 48) return
    const { nodes, refs, ctes } = blockReferences(text, engine, node, scope)
    const query =
      node.name === 'Statement' ||
      nodes.some(
        (n) => n.name === 'Keyword' && /^(SELECT|WITH|DELETE|INSERT|UPDATE)$/i.test(text.slice(n.from, n.to)),
      )
    if (query)
      for (const { ref, token, operation } of refs)
        sites.push({ ...ref, operation, from: token.from, to: token.to })
    for (const part of nodes) if (part.name === 'Parens') visit(part, depth + 1, ctes)
  }
  for (const st of parseScript(text, engine).topNode.getChildren('Statement')) visit(st, 0)
  return sites.sort((a, b) => a.from - b.from)
}
// Complete just the missing identifier in a parsed relation position.
// A dot in a SELECT expression, a decimal, a comment or a string is not a table.
export function completionRelation(prefix: string, engine: Engine): SqlReference | undefined {
  if (!prefix.endsWith('.') || isNonSql(engine)) return
  const sql = prefix + 'dbsail_completion'
  const item = referencedTables(sql, engine).at(-1)
  if (item?.to !== sql.length || !item.schema || item.name.toLowerCase() !== 'dbsail_completion') return
  return { name: '', schema: item.schema, ...(item.catalog ? { catalog: item.catalog } : {}) }
}
// Resolve only relations in the statement under the cursor. A qualified name,
// including a qualifier reached through an alias, must never fall through to
// a similarly named table in the editor's default schema.
export function sqlReferences(text: string, pos: number, engine: Engine): SqlReferences {
  const items: SqlReference[] = []
  if (isNonSql(engine) || !text || text.length > referenceLimit) return { items }
  const statements = parseScript(text, engine).topNode.getChildren('Statement')
  const statement = statements.find((s) => pos >= s.from && pos <= s.to)
  if (!statement) return { items }
  const { nodes, refs } = blockReferences(text, engine, statement)
  const includes = (n: SyntaxNode) => n.from <= pos && pos <= n.to
  let hit: SqlReferences['hit']
  const aliases = new Map<string, SqlReference | undefined>()
  const match = (ref: SqlReference, token: SyntaxNode) => ({ ...ref, from: token.from, to: token.to })
  for (const { ref, token, alias } of refs) {
    if (includes(token)) hit = match(ref, token)
    if (alias && ref.alias && includes(alias)) hit = match(ref, alias)
    const key = ref.alias ?? ref.name
    aliases.set(key, aliases.has(key) ? undefined : ref)
    items.push(ref)
  }
  if (!hit) {
    const here = nodes.find(includes)
    if (here?.name === 'CompositeIdentifier') {
      const parts = identifiers(here)
      if (parts.length === 2 && includes(parts[0])) {
        const ref = aliases.get(objectName(text, parts[0], engine))
        if (ref) hit = match(ref, parts[0])
      }
    }
  }
  return { items, hit }
}
// SQL exports can only suggest a destination for a single, named source.
// Keep all explicit database, catalog and schema identifiers separate.
export function resultSource(
  text: string,
  engine: Engine,
  scope: string,
): { name: string; schema?: SqlScope } | undefined {
  if (isNonSql(engine) || !text || text.length > 100000) return
  const statements = parseScript(text, engine).topNode.getChildren('Statement')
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
  const ref = relation(text, token, engine)
  if (!ref) return
  const { name, schema, catalog } = ref
  if (catalog && schema) return { name, schema: { catalog, schema } }
  if (schema) {
    if (
      isPg(engine) ||
      engine === 'sqlserver' ||
      isMysql(engine) ||
      engine === 'clickhouse' ||
      engine === 'oracle' ||
      (engine === 'sqlite' && schema === 'main') ||
      engine === 'duckdb'
    )
      return { name, schema }
    if (schema !== scope) return
  }
  return { name }
}
// Conservative, statement-scoped name checks. Omit unresolved references in
// nested queries and CTEs, where names are not necessarily catalog objects.
export function analyze(text: string, engine: Engine, tables: Table[], defaultSchema?: string): Diagnostic[] {
  if (isNonSql(engine) || !tables.length || text.length > 100000) return []
  const tree = parseScript(text, engine)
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
      if (engine === 'sqlserver' && ident(token) && defaultSchema && tables[0].schema !== defaultSchema) {
        unqualified = false
        continue
      }
      if (token?.name === 'CompositeIdentifier') {
        const parts = identifiers(token)
        if (
          parts.length === 2 &&
          tables.some((t) =>
            engine === 'sqlserver' || engine === 'sqlite' || engine === 'duckdb'
              ? t.schema?.toLowerCase() === name(parts[0]).toLowerCase()
              : t.schema === objectName(text, parts[0], engine),
          )
        ) {
          ignored.add(token.from)
          token = parts[1]
        }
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
        (n.name === 'Identifier' ||
          ((engine === 'oracle' || engine === 'sqlserver' || engine === 'postgres') && ident(n))) &&
        (i === 1 || raw(nodes[i - 1]) === ',') &&
        (i + 1 === start || raw(nodes[i + 1]) === ',' || keyword(i + 1) === 'AS')
      )
        check(n, first)
    }
  }
  return diagnostics
}
