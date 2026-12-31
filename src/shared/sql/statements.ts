import { tr } from '../i18n'
import type {
  Engine,
  Table,
  Cell,
  RowKey,
  Change,
  Browse,
  Column,
  ParamValue,
  Profile,
  Catalog,
} from '../model'
import { isMysql, isOceanBase, isPg, operators, sortColumns, MAX_SORT_COLUMNS } from '../model'
export { isMysql } from '../model'

export function quote(e: Engine, name: string) {
  if (!name || name.includes('\0')) throw new Error(tr('无效的数据库对象名称'))
  if (e === 'sqlserver') {
    if (name.length > 128) throw new Error(tr('SQL Server 标识符最多 128 个字符'))
    return '[' + name.replaceAll(']', ']]') + ']'
  }
  if (e === 'firebird' && Array.from(name).length > 63) throw Error(tr('Firebird 标识符最多 63 个字符'))
  if (e === 'oracle' && (name.includes('"') || new TextEncoder().encode(name).length > 128))
    throw new Error(tr('Oracle 标识符不能包含双引号，最多 128 字节'))
  const q = isMysql(e) ? '`' : '"'
  if (e === 'clickhouse') name = name.replaceAll('\\', '\\\\')
  return q + name.replaceAll(q, q + q) + q
}
// A DuckDB temporary table can even shadow main.name. Keep each identifier
// separate: both the catalog and the schema can themselves contain dots.
export type SqlScope = string | { catalog: string; schema: string }
export function scopeOf(t: { schema?: string; catalog?: string }): SqlScope | undefined {
  return t.catalog && t.schema ? { catalog: t.catalog, schema: t.schema } : t.schema
}
export function objectScope(p: Profile, catalog?: Catalog): SqlScope {
  if (p.engine === 'duckdb' && catalog?.catalog) return { catalog: catalog.catalog, schema: catalog.schema }
  return isMysql(p.engine) || p.engine === 'clickhouse' ? p.database : p.schema
}
export function tableName(e: Engine, name: string, scope?: SqlScope) {
  const schema = typeof scope === 'string' ? scope : scope?.schema
  const catalog = typeof scope === 'object' ? scope.catalog : undefined
  const parts: string[] = []
  if ((e === 'duckdb' || e === 'sqlserver') && catalog) parts.push(catalog)
  if (
    schema &&
    (isPg(e) ||
      isMysql(e) ||
      e === 'clickhouse' ||
      e === 'oracle' ||
      e === 'sqlserver' ||
      e === 'duckdb' ||
      (e === 'sqlite' && schema === 'main'))
  )
    parts.push(schema)
  return [...parts, name].map((part) => quote(e, part)).join('.')
}
// Only for SELECTs generated here. Never rewrite user SQL.
export function limitSelect(e: Engine, sql: string, limit: number, join = ' ') {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(tr('返回行数无效'))
  if (e === 'sqlserver')
    return sql.replace(/^SELECT(?: DISTINCT)?\b/, (head) => head + ' TOP (' + limit + ')')
  if (e === 'oracle' || e === 'firebird') return sql + join + 'FETCH FIRST ' + limit + ' ROWS ONLY'
  return sql + join + 'LIMIT ' + limit
}
export function pageClause(e: Engine, offset: number, size: number, ordered: boolean) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || size < 1 || size > 50000 || offset < 0)
    throw new Error(tr('分页范围无效'))
  if (e === 'sqlserver' || e === 'oracle' || e === 'firebird')
    return (
      (e === 'sqlserver' && !ordered ? ' ORDER BY (SELECT NULL)' : '') +
      ' OFFSET ' +
      offset +
      ' ROWS FETCH NEXT ' +
      size +
      ' ROWS ONLY'
    )
  if (e === 'questdb') return ' LIMIT ' + offset + ', ' + (offset + size)
  return ' LIMIT ' + size + ' OFFSET ' + offset
}
export function literal(e: Engine, v: Cell) {
  if (v === null) return 'NULL'
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(tr('数字超出范围'))
    return String(v)
  }
  if (typeof v === 'boolean')
    return e === 'sqlserver' || e === 'oracle' ? (v ? '1' : '0') : v ? 'TRUE' : 'FALSE'
  if (v.includes('\0')) throw new Error(tr('文本中包含空字符，无法导出为 SQL'))
  if (e === 'oracle' && v.length > 1000 && new TextEncoder().encode(v).length > 4000) {
    // Portable Oracle text literals are limited by bytes. Split on Unicode
    // code points and promote each fragment to CLOB before concatenation.
    return v
      .match(/.{1,1000}/gsu)!
      .map((part) => "TO_CLOB('" + part.replaceAll("'", "''") + "')")
      .join(' || ')
  }
  return (
    (e === 'sqlserver' ? "N'" : "'") +
    (isMysql(e) || e === 'clickhouse' ? v.replaceAll('\\', '\\\\') : v).replaceAll("'", "''") +
    "'"
  )
}

interface Parameter {
  name: string
  from: number
  to: number
}
export interface Statement {
  engine: Engine
  sql: string
  from: number
  to: number
  words: string[]
  writesInCte?: boolean
  constantWhere?: boolean
  params: Parameter[]
}
const dataChanges = new Set(['UPDATE', 'INSERT', 'MERGE', 'DELETE', 'REPLACE'])
// Spot common unconditional predicates without evaluating SQL. Match only the
// outer WHERE and avoid treating "WHERE 1=1 AND id=..." as an unfiltered write.
function unconditionalWhere(text: string) {
  return /^\s*(?:\(\s*)?(?:TRUE\b|1\s*=\s*1\b|0\s*=\s*0\b)(?:\s*\))?\s*(?:$|RETURNING\b|ORDER\s+BY\b|LIMIT\b|OFFSET\b|FETCH\b|OR\b)/i.test(
    text,
  )
}
// Keep original offsets for editor selection and errors. Ignore semicolons inside
// quoted identifiers, comments and PostgreSQL functions. SQLite trigger blocks
// and DELIMITER directives need their own terminator.
export function splitSql(source: string, engine: Engine = 'sqlite'): Statement[] {
  const out: Statement[] = []
  const mysql = isMysql(engine)
  const pg = isPg(engine) || engine === 'questdb' || engine === 'duckdb'
  const clickhouse = engine === 'clickhouse'
  const ms = engine === 'sqlserver'
  let start = 0,
    i = 0,
    depth = 0,
    block = 0,
    delimiter = ';'
  let hasWith = false,
    groupStart = false,
    writesInCte = false,
    whereEnd = -1
  let params: Parameter[] = []
  let words: string[] = [],
    content = false,
    trigger = false
  const push = (end: number, next: number) => {
    const raw = source.slice(start, end)
    if (content && raw.trim()) {
      const from = start + raw.length - raw.trimStart().length
      out.push({
        engine,
        sql: raw.trim(),
        from,
        to: end,
        words,
        ...(writesInCte && { writesInCte: true }),
        ...(whereEnd >= 0 && unconditionalWhere(source.slice(whereEnd, end)) && { constantWhere: true }),
        params: params.map((p) => ({ name: p.name, from: p.from - from, to: p.to - from })),
      })
    }
    params = []
    start = next
    content = false
    words = []
    block = 0
    trigger = false
    hasWith = groupStart = writesInCte = false
    whereEnd = -1
    depth = 0
  }
  while (i < source.length) {
    const c = source[i],
      n = source[i + 1]
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (
      ms &&
      (c === 'G' || c === 'g') &&
      (n === 'o' || n === 'O') &&
      !source.slice(source.lastIndexOf('\n', i - 1) + 1, i).trim()
    ) {
      const separator = /^GO[ \t]*(?:--[^\n]*)?(?:\r?\n|$)/i.exec(source.slice(i))
      if (separator) {
        push(i, i + separator[0].length)
        i += separator[0].length
        continue
      }
    }
    if (mysql && !content && (c === 'D' || c === 'd')) {
      const m = /^delimiter[ \t]+(\S+)[ \t]*(?:\r?\n|$)/i.exec(source.slice(i))
      if (m) {
        delimiter = m[1]
        i += m[0].length
        start = i
        continue
      }
    }
    if (source.startsWith(delimiter, i) && block === 0) {
      push(i, i + delimiter.length)
      i += delimiter.length
      continue
    }
    if (
      (c === '-' && n === '-' && (!mysql || !source[i + 2] || /\s/.test(source[i + 2]))) ||
      ((mysql || clickhouse) && c === '#')
    ) {
      const end = source.indexOf('\n', i + 1)
      i = end < 0 ? source.length : end + 1
      continue
    }
    if (c === '/' && n === '*') {
      if (mysql && (source[i + 2] === '!' || /^[MT]!$/i.test(source.slice(i + 2, i + 4)))) {
        content = true
        words.push('EXECUTABLE_COMMENT')
      }
      i += 2
      let nesting = 1
      while (i < source.length && nesting) {
        if ((pg || ms) && source[i] === '/' && source[i + 1] === '*') {
          nesting++
          i += 2
        } else if (source[i] === '*' && source[i + 1] === '/') {
          nesting--
          i += 2
        } else i++
      }
      continue
    }
    content = true
    const startsGroup = groupStart
    groupStart = c === '('
    if (engine === 'oracle' && /[nq]/i.test(c)) {
      const tag = /^n?q'([^\s])/i.exec(source.slice(i, i + 4))
      if (tag) {
        const opening = tag[1]
        const match: Record<string, string> = { '[': ']', '{': '}', '(': ')', '<': '>' }
        const end = source.indexOf((match[opening] ?? opening) + "'", i + tag[0].length)
        i = end < 0 ? source.length : end + 2
        continue
      }
    }
    if (
      c === "'" ||
      c === '"' ||
      (c === '`' && !pg && !ms && engine !== 'oracle') ||
      (c === '[' && (engine === 'sqlite' || ms))
    ) {
      const end = c === '[' ? ']' : c
      const escaped =
        clickhouse ||
        (mysql && c !== '`') ||
        (pg && c === "'" && /[eE]/.test(source[i - 1] ?? '') && !/\w/.test(source[i - 2] ?? ''))
      i++
      while (i < source.length) {
        if (escaped && source[i] === '\\') {
          i += 2
          continue
        }
        if (source[i++] === end) {
          if (source[i] === end && (end !== ']' || ms)) {
            i++
            continue
          }
          break
        }
      }
      continue
    }
    if ((pg || clickhouse) && c === '$') {
      const tag = /^\$(?:[a-zA-Z_]\w*)?\$/.exec(source.slice(i))?.[0]
      if (tag) {
        const end = source.indexOf(tag, i + tag.length)
        i = end < 0 ? source.length : end + tag.length
        continue
      }
    }
    // Named bind values are recognized only outside quoted text, casts,
    // identifiers, PostgreSQL dollar blocks and comments.
    if (c === ':' && !/[:\w$]/.test(source[i - 1] ?? '') && n && /[a-z_]/i.test(n)) {
      const from = i++
      while (i < source.length && /[a-z0-9_]/i.test(source[i])) i++
      params.push({ name: source.slice(from + 1, i), from, to: i })
      continue
    }
    if (c === '(') depth++
    if (c === ')') depth = Math.max(0, depth - 1)
    if (/[a-z_]/i.test(c)) {
      const from = i++
      while (i < source.length && /[a-z0-9_$]/i.test(source[i]) && !source.startsWith(delimiter, i)) i++
      const token = source.slice(from, i).toUpperCase()
      if (!depth) {
        words.push(token)
        if (token === 'WHERE') whereEnd = i
        if (token === 'WITH') hasWith = true
      } else if (hasWith && startsGroup && dataChanges.has(token)) {
        // PostgreSQL can return rows from a CTE that writes data even if the
        // outer statement is a SELECT. Keep nested words out of the verb list.
        writesInCte = true
      }
      if (engine === 'sqlite' && words[0] === 'CREATE' && token === 'TRIGGER' && words.length <= 3)
        trigger = true
      if (trigger && (token === 'BEGIN' || token === 'CASE')) block++
      if (trigger && token === 'END') block = Math.max(0, block - 1)
      continue
    }
    i++
  }
  push(source.length, source.length)
  return out
}
export function currentStatement(text: string, pos: number, engine: Engine) {
  const stmts = splitSql(text, engine)
  return stmts.find((s) => pos <= s.to) ?? stmts.at(-1)
}
export function verb(s: Statement) {
  if (s.words[0] === 'WITH')
    return (
      s.words.find((w) =>
        ['SELECT', 'UPDATE', 'DELETE', 'INSERT', 'MERGE', 'REPLACE', 'VALUES'].includes(w),
      ) ?? 'WITH'
    )
  return s.words[0] ?? ''
}
export function isRead(s: Statement) {
  if (s.writesInCte) return false
  const command = verb(s)
  if (
    s.engine === 'questdb' &&
    (!['SELECT', 'SHOW', 'EXPLAIN'].includes(command) ||
      s.words.some((w) =>
        [
          'INSERT',
          'UPDATE',
          'DELETE',
          'TRUNCATE',
          'ALTER',
          'DROP',
          'CREATE',
          'RENAME',
          'BACKUP',
          'SNAPSHOT',
          'VACUUM',
          'RESUME',
          'CANCEL',
          'COPY',
          'REINDEX',
          'REPAIR',
          'SET',
          'GRANT',
          'REVOKE',
          'CHECKPOINT',
        ].includes(w),
      ))
  )
    return false
  if (
    s.engine === 'firebird' &&
    s.words.some((w) => ['GEN_ID', 'INTO', 'LOCK', 'RDB$SET_CONTEXT', 'RECREATE'].includes(w))
  )
    return false
  if (s.engine === 'sqlserver' || s.engine === 'oracle' || s.engine === 'firebird') {
    if (command !== 'SELECT') return false
    if (
      s.words.some((w) =>
        [
          'UPDATE',
          'INSERT',
          'DELETE',
          'MERGE',
          'EXEC',
          'EXECUTE',
          'TRUNCATE',
          'DROP',
          'ALTER',
          'CREATE',
          'GRANT',
          'REVOKE',
          'DENY',
          'DBCC',
          'SET',
          'USE',
          'BEGIN',
          'COMMIT',
          'ROLLBACK',
          'BACKUP',
          'RESTORE',
          'KILL',
          'NEXTVAL',
        ].includes(w),
      )
    )
      return false
    if (s.words.join(' ').includes('NEXT VALUE FOR')) return false
  }
  // EXPLAIN ANALYZE can execute the statement. MySQL-compatible servers
  // may also execute the contents of version-specific block comments.
  if (s.words.includes('EXECUTABLE_COMMENT') || s.words.includes('INTO')) return false
  if (command === 'EXPLAIN' && s.words.some((word) => dataChanges.has(word))) return false
  return ['SELECT', 'SHOW', 'EXPLAIN', 'DESCRIBE', 'DESC', 'VALUES', 'TABLE'].includes(command)
}
export function warning(s: Statement, production: boolean): string | undefined {
  const cmd = verb(s)
  if (s.writesInCte) return tr('WITH 子句包含写入操作，请核对目标和影响范围')
  if (cmd === 'EXPLAIN' && s.words.some((word) => dataChanges.has(word)))
    return tr('该执行计划包含写入语句，使用 ANALYZE 可能实际更改数据')
  if (
    s.engine === 'sqlserver' &&
    s.words.some((word, i) => i > 0 && ['DELETE', 'UPDATE', 'DROP', 'TRUNCATE'].includes(word)) &&
    s.words[0] !== 'WITH'
  )
    return tr('SQL Server 批次包含数据或结构变更，请逐条核对')
  if (
    s.words.includes('EXECUTABLE_COMMENT') ||
    ['DROP', 'TRUNCATE', 'ALTER', 'REPLACE', 'ATTACH', 'DETACH', 'RECREATE'].includes(cmd)
  )
    return tr('涉及对象或数据变更')
  if (['DELETE', 'UPDATE'].includes(cmd) && !s.words.includes('WHERE'))
    return tr('没有 WHERE 条件，可能影响整张表')
  if (['DELETE', 'UPDATE'].includes(cmd) && s.constantWhere) return tr('WHERE 条件恒为真，可能影响整张表')
  if (production && !isRead(s)) return tr('将在生产环境执行变更')
  if (production && s.words[0] === 'WITH') return tr('将在生产环境运行 WITH 语句，请确认各子查询的作用')
}
// Production WITH queries keep their interactive confirmation. A read-only
// CTE needs no second person to authorize it. Apply the same rule in both
// clients and on the server, including data-changing CTEs and risky batches.
export function requiresReview(s: Statement) {
  return !isRead(s) || !!warning(s, false)
}
export function isDDL(s: Statement) {
  return (
    ['CREATE', 'DROP', 'RENAME', 'ALTER', 'TRUNCATE', 'REINDEX', 'COMMENT', 'RECREATE'].includes(verb(s)) ||
    (verb(s) === 'REFRESH' && s.words[1] === 'MATERIALIZED' && s.words[2] === 'VIEW')
  )
}
export function isNumeric(type: string, engine?: Engine) {
  // LONG in Oracle stores text. Only QuestDB uses it for signed 64-bit integers.
  if (engine === 'questdb' && /^(?:byte|short|long)$/i.test(type)) return true
  type = type.replace(/^LowCardinality\((.*)\)$/i, '$1').replace(/^Nullable\((.*)\)$/i, '$1')
  return (
    !/\[\d*\]$/.test(type) &&
    /^(?:u?(?:tiny|small|medium|big|huge)?int(?:eger|2|4|8|16|32|64|128|256)?|decimal(?:32|64|128|256)?|numeric|float(?:4|8|32|64)?|double|real|binary_float|binary_double|number|(?:small)?money|(?:big|small)?serial)\b/i.test(
      type,
    )
  )
}
export function isBinary(type: string) {
  return /blob|^array$|binary(?!_float|_double)|bytea|^bytes$|^image$|^rowversion$|^(?:long )?raw\b|^bfile$/i.test(
    type,
  )
}
export function asCell(col: Column, input: string, engine?: Engine): Cell {
  if (isNumeric(col.type, engine)) {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(input.trim()))
      throw new Error(tr('{0} 需要填写数字', col.name))
    if (
      (/int/i.test(col.type) || (engine === 'questdb' && /^(?:byte|short|long)$/i.test(col.type))) &&
      !/^[+-]?\d+$/.test(input.trim())
    )
      throw new Error(tr('{0} 需要整数', col.name))
    return input.trim()
  }
  if (/^(bool|bit\b)/i.test(col.type)) {
    if (!/^(true|false|1|0)$/i.test(input)) throw new Error(tr('{0} 需要 true 或 false', col.name))
    return /true|1/i.test(input)
  }
  return input
}
export function isVector(e: Engine, type: string) {
  return isOceanBase(e) && /^VECTOR\(\d+\)$/i.test(type)
}
// A direct VECTOR read is rendered with six significant digits. Widen each
// float before formatting so the text round-trips through edits and exports.
export function vectorText(key: string) {
  return (
    "CONCAT('[', ARRAY_TO_STRING(ARRAY_MAP(dbsail_v -> CAST(dbsail_v AS DOUBLE), " + key + "), ','), ']')"
  )
}
export function checkVectorFilter(e: Engine, type: string, op: string) {
  if (isVector(e, type) && !['eq', 'ne', 'isnull', 'notnull', 'contains', 'starts'].includes(op))
    throw new Error(tr('向量不支持大小比较。请在 SQL 中使用 L2_DISTANCE 等距离函数。'))
}
// Only normalize values when the destination column type is known. In
// particular, preserve ISO-like strings in identifiers and free text.
export function columnValue(e: Engine, type: string, value: Cell) {
  if (value !== null && isVector(e, type)) {
    let items: unknown
    try {
      items = typeof value === 'string' ? JSON.parse(value) : undefined
    } catch {
      /* invalid array */
    }
    const dimensions = Number(type.slice(7, -1))
    if (
      !Array.isArray(items) ||
      items.length !== dimensions ||
      !items.every((v) => typeof v === 'number' && Number.isFinite(Math.fround(v)))
    )
      throw new Error(tr('请为 ') + type + tr(' 输入包含 ') + dimensions + tr(' 个有限数字的 JSON 数组'))
    return value
  }

  if (e !== 'oracle' || typeof value !== 'string' || !/^(?:DATE|TIMESTAMP)\b/i.test(type)) return value
  let input = value.replace(/^(\d{4}-\d\d-\d\d)T(?=\d\d:)/, '$1 ')
  if (/WITH TIME ZONE$/i.test(type))
    input = input.replace(/Z$/i, '+00:00').replace(/\s*([+-]\d\d:\d\d)$/, ' $1')
  return input
}
export class Binder {
  values: Cell[] = []
  constructor(
    readonly engine: Engine,
    readonly preview = false,
  ) {}
  bind(v: Cell) {
    this.values.push(v)
    if (this.preview) return literal(this.engine, v)
    if (this.engine === 'sqlserver') return '@dbsail_' + this.values.length
    if (this.engine === 'oracle') return ':' + this.values.length
    if (this.engine === 'clickhouse') {
      const type =
        v === null
          ? 'Nullable(String)'
          : typeof v === 'boolean'
            ? 'Bool'
            : typeof v === 'number'
              ? Number.isSafeInteger(v)
                ? 'Int64'
                : 'Float64'
              : 'String'
      return '{dbsail_' + this.values.length + ':' + type + '}'
    }
    return isPg(this.engine) || this.engine === 'questdb' || this.engine === 'duckdb'
      ? '$' + this.values.length
      : '?'
  }
  q(s: string) {
    return quote(this.engine, s)
  }
}
export function bindStatement(engine: Engine, s: Statement, parameters: ParamValue[] = []) {
  if (!s.params.length) return { sql: s.sql, values: [] as Cell[] }
  const values = new Map(parameters.map((p) => [p.name, p.value]))
  if (values.size !== parameters.length) throw new Error(tr('参数名不能重复'))
  let sql = '',
    pos = 0
  const bind = new Binder(engine),
    numbers = new Map<string, string>()
  for (const p of s.params) {
    if (!values.has(p.name)) throw new Error(tr('缺少 SQL 参数 :') + p.name)
    let marker = numbers.get(p.name)
    if (!marker) {
      const value = values.get(p.name)!
      marker = bind.bind(value)
      // CockroachDB cannot infer a standalone placeholder's type (SELECT :city).
      // Type only user parameters. Generated predicates and writes can infer their
      // types from the target column, including DECIMAL and UUID.
      if (engine === 'firebird') {
        const type =
          typeof value === 'boolean'
            ? 'BOOLEAN'
            : typeof value === 'number'
              ? Number.isSafeInteger(value)
                ? 'BIGINT'
                : 'DOUBLE PRECISION'
              : 'VARCHAR(8191)'
        marker = 'CAST(' + marker + ' AS ' + type + ')'
      }
      if (engine === 'cockroachdb') {
        const type =
          typeof value === 'boolean'
            ? 'BOOL'
            : typeof value === 'number'
              ? Number.isSafeInteger(value)
                ? 'INT8'
                : 'FLOAT8'
              : 'STRING'
        marker = 'CAST(' + marker + ' AS ' + type + ')'
      }
    }
    // Oracle SQL binds positionally, including repeated placeholders.
    if (
      isPg(engine) ||
      engine === 'questdb' ||
      engine === 'duckdb' ||
      engine === 'clickhouse' ||
      engine === 'sqlserver'
    )
      numbers.set(p.name, marker)
    sql += s.sql.slice(pos, p.from) + marker
    pos = p.to
  }
  return { sql: sql + s.sql.slice(pos), values: bind.values }
}
export function findColumn(table: Table, name: string) {
  const col = table.columns.find((c) => c.name === name)
  if (!col) throw new Error(tr('表 {0} 中找不到列 {1}，请刷新结构', table.name, name))
  return col
}
export function textMatch(
  e: Engine,
  key: string,
  value: string,
  start: boolean,
  bind: (value: string) => string,
  columnType = '',
) {
  if (e === 'firebird') {
    const text = 'CAST(' + key + ' AS VARCHAR(8191))'
    const marker = 'CAST(' + bind(value) + ' AS VARCHAR(8191))'
    return start ? 'UPPER(' + text + ') STARTING WITH UPPER(' + marker + ')' : text + ' CONTAINING ' + marker
  }
  if (e === 'questdb')
    return `strpos(lower(cast(${key} as string)), lower(cast(${bind(value)} as string))) ${start ? '= 1' : '> 0'}`
  if (e === 'clickhouse')
    return `positionCaseInsensitiveUTF8(toString(${key}), ${bind(value)}) ${start ? '= 1' : '> 0'}`
  const type = isMysql(e) ? 'CHAR' : e === 'sqlserver' ? 'NVARCHAR(MAX)' : 'TEXT'
  const str = isVector(e, columnType)
    ? vectorText(key)
    : e === 'oracle'
      ? key
      : 'CAST(' + key + ' AS ' + type + ')'
  const escapes = e === 'sqlserver' ? /[!_%\[]/g : /[!_%]/g
  const expr = bind((start ? '' : '%') + value.replace(escapes, '!$&') + '%')
  return 'LOWER(' + str + ') LIKE LOWER(' + expr + ") ESCAPE '!'"
}

function projected(e: Engine, c: Column) {
  const key = quote(e, c.name)
  if (isVector(e, c.type)) return vectorText(key) + ' AS ' + key
  // TDS converts DECIMAL to JS Number and timestamps to Date. Select text
  // for generated reads to preserve 38 decimal digits and 100 ns resolution.
  if (e === 'sqlserver') {
    if (/^rowversion$/i.test(c.type))
      return 'CONVERT(varchar(18), CONVERT(binary(8), ' + key + '), 1) AS ' + key
    if (/^(?:numeric|decimal|(?:small)?money)\b/i.test(c.type))
      return 'CONVERT(varchar(64), ' + key + ', 2) AS ' + key
    if (/^(?:date|datetime(?:2|offset)?|smalldatetime|time)\b/i.test(c.type))
      return 'CONVERT(varchar(48), ' + key + ', 126) AS ' + key
  }
  if (e === 'oracle' && /^(?:DATE|TIMESTAMP)\b/i.test(c.type)) {
    const format =
      'YYYY-MM-DD HH24:MI:SS' +
      (/^TIMESTAMP/i.test(c.type) ? '.FF9' : '') +
      (/WITH TIME ZONE/i.test(c.type) ? ' TZH:TZM' : '')
    return 'TO_CHAR(' + key + ", '" + format + "') AS " + key
  }
  return key
}
export function lobCompare(key: string, type: string, marker: string) {
  return (
    'DBMS_LOB.COMPARE(' + key + ', ' + (/^nclob/i.test(type) ? 'TO_NCLOB' : 'TO_CLOB') + '(' + marker + '))'
  )
}
export function pageSql(e: Engine, t: Table, p: Browse, preview = false) {
  const b = new Binder(e, preview),
    q = (s: string) => b.q(s)
  const clauses: string[] = []
  const like = (col: Column, value: string, start = false) =>
    textMatch(e, q(col.name), value, start, (v) => b.bind(v), col.type)
  if (p.search) {
    const matches = t.columns.filter((c) => !isBinary(c.type)).map((c) => like(c, p.search))
    if (matches.length) clauses.push('(' + matches.join(' OR ') + ')')
  }
  for (const f of p.filters) {
    if (!Object.hasOwn(operators, f.op)) throw new Error(tr('未知筛选条件'))
    const column = findColumn(t, f.column)
    checkVectorFilter(e, column.type, f.op)
    const k = q(f.column)
    if (f.op === 'isnull' || f.op === 'notnull')
      clauses.push(k + (f.op === 'isnull' ? ' IS NULL' : ' IS NOT NULL'))
    else if (f.op === 'contains' || f.op === 'starts') clauses.push(like(column, f.value, f.op === 'starts'))
    else if (e === 'oracle' && /^n?clob\b/i.test(column.type)) {
      if (f.op !== 'eq' && f.op !== 'ne')
        throw new Error(tr('Oracle 大文本列支持相等、不等、包含或开头筛选。'))
      clauses.push(lobCompare(k, column.type, b.bind(f.value)) + (f.op === 'eq' ? ' = 0' : ' <> 0'))
    } else
      clauses.push(
        `${k} ${{ eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }[f.op]} ${b.bind(columnValue(e, column.type, f.value))}`,
      )
  }
  const base =
    ' FROM ' + tableName(e, t.name, scopeOf(t)) + (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '')
  // Sort by the source value, not a projected text alias (e.g. DECIMAL).
  const orderKey = (name: string) => (e === 'sqlserver' || e === 'oracle' ? q(t.name) + '.' : '') + q(name)
  const sorts = sortColumns(p.sort)
  if (sorts.length > MAX_SORT_COLUMNS) throw new Error(tr('最多按 {0} 列排序。', MAX_SORT_COLUMNS))
  const sorted = new Set<string>()
  const keys = sorts.map((sort) => {
    const column = findColumn(t, sort.column)
    if (sorted.has(column.name)) throw new Error(tr('排序字段不能重复。'))
    sorted.add(column.name)
    if (isVector(e, column.type))
      throw new Error(tr('向量列不能直接排序。请在 SQL 中按 L2_DISTANCE 等距离函数排序。'))
    if (e === 'oracle' && /^(?:n?clob|blob)\b/i.test(column.type))
      throw new Error(tr('Oracle 大字段不能直接排序，请选择其他列。'))
    return orderKey(column.name) + (sort.desc ? ' DESC' : ' ASC')
  })
  // Only append missing primary key components, after the user's last key.
  // This keeps pagination and streaming exports stable when values tie.
  for (const c of t.columns) if (c.pk && !sorted.has(c.name)) keys.push(orderKey(c.name))
  const order = keys.length ? ' ORDER BY ' + keys.join(', ') : ''
  const paging = pageClause(e, p.offset, p.size, !!order)
  return {
    count: (e === 'sqlserver' ? 'SELECT COUNT_BIG(*)' : 'SELECT COUNT(*)') + base,
    // A bounded sample requires neither COUNT(*) nor a sort of all matches.
    sample: (columns: string[]) =>
      limitSelect(
        e,
        'SELECT ' + columns.map((name) => projected(e, findColumn(t, name))).join(', ') + base,
        p.size,
      ),
    all: (columns: string[], local = false) =>
      'SELECT ' +
      columns
        .map((name) => {
          const c = findColumn(t, name)
          return local ? q(c.name) : projected(e, c)
        })
        .join(', ') +
      base +
      order,
    sql: 'SELECT ' + t.columns.map((c) => projected(e, c)).join(', ') + base + order + paging,
    params: b.values,
  }
}
// Row snapshots are positional. A refreshed catalog with an altered primary
// key or a different column order must not reinterpret a pending edit.
export function editLayout(t: Table) {
  return JSON.stringify([
    t.catalog,
    t.schema,
    t.name,
    t.kind,
    t.columns.map((c) => [c.name, c.type, c.pk, c.generated, c.auto, c.nullable, c.default]),
  ])
}
// Bound the number of OR branches and parameters per query, including wide
// composite keys. Reuse the browse projection so type and precision agree.
export function reviewGroupSize(width: number) {
  return Math.max(1, Math.min(64, Math.floor(512 / Math.max(1, width))))
}

export function reviewRowsSql(e: Engine, t: Table, keys: RowKey[]) {
  const pk = t.columns.filter((c) => c.pk)
  if (
    t.kind !== 'table' ||
    !pk.length ||
    !keys.length ||
    keys.length > reviewGroupSize(pk.length) ||
    keys.some(
      (key) =>
        pk.length !== key.length ||
        pk.some((c, i) => key[i][0] !== c.name || key[i][1] === null || isBinary(c.type)),
    )
  )
    throw new Error(tr('需要完整且非空的原始主键才能核对记录。'))
  const b = new Binder(e)
  const bind = (key: RowKey, i: number) => b.bind(columnValue(e, pk[i].type, key[i][1]))
  const predicate =
    pk.length === 1 && keys.length > 1
      ? b.q(pk[0].name) + ' IN (' + keys.map((key) => bind(key, 0)).join(', ') + ')'
      : keys
          .map((key) => '(' + pk.map((c, i) => b.q(c.name) + ' = ' + bind(key, i)).join(' AND ') + ')')
          .join(' OR ')
  const statement =
    'SELECT ' +
    t.columns.map((c) => projected(e, c)).join(', ') +
    ' FROM ' +
    tableName(e, t.name, scopeOf(t)) +
    ' WHERE ' +
    predicate
  return { sql: limitSelect(e, statement, keys.length + 1), params: b.values }
}
export function changeSql(e: Engine, table: Table, change: Change, preview = false) {
  if (table.kind !== 'table') throw new Error(tr('视图仅支持浏览'))
  const b = new Binder(e, preview),
    q = (s: string) => b.q(s),
    target = tableName(e, table.name, scopeOf(table))
  const names = Object.keys(change.values)
  const valueFor = (key: string) => b.bind(columnValue(e, findColumn(table, key).type, change.values[key]))
  for (const name of names) {
    const col = findColumn(table, name)
    if (e === 'oracle' && change.values[name] === '')
      throw new Error(tr('Oracle 会把空字符串存为 NULL，请明确设置 NULL 或输入内容。'))
    if (e === 'sqlserver' && col.auto) throw new Error(tr('SQL Server 标识列由数据库生成，不能直接修改'))
    if (col.generated || isBinary(col.type)) throw new Error(tr('{0} 是生成列或二进制列，不能直接编辑', name))
  }
  let sql: string
  if (change.action === 'insert') {
    if (e === 'oracle' && !names.length) {
      const first = table.columns.find((c) => !c.generated)
      if (!first) throw new Error(tr('该表没有可插入的字段'))
      return { sql: 'INSERT INTO ' + target + ' (' + q(first.name) + ') VALUES (DEFAULT)', params: b.values }
    }
    sql =
      `INSERT INTO ${target} ` +
      (names.length
        ? `(${names.map(q).join(', ')}) VALUES (${names.map(valueFor).join(', ')})`
        : isMysql(e)
          ? '() VALUES ()'
          : 'DEFAULT VALUES')
  } else {
    if (!table.columns.some((c) => c.pk) || change.original?.length !== table.columns.length)
      throw new Error(tr('缺少主键或原始行，请刷新数据'))
    if (change.action === 'delete') sql = `DELETE FROM ${target}`
    else if (change.action === 'update' && names.length) {
      sql = `UPDATE ${target} SET ` + names.map((n) => `${q(n)} = ${valueFor(n)}`).join(', ')
    } else throw new Error(tr('没有可更新的字段'))
    // Include the old column values so someone else's edit cannot be overwritten silently.
    const where = table.columns
      .map((c, i) => {
        const val = change.original![i]
        if (val === null) return q(c.name) + ' IS NULL'
        if (
          e === 'sqlserver' &&
          /^rowversion$/i.test(c.type) &&
          typeof val === 'string' &&
          /^0x[0-9a-f]{16}$/i.test(val)
        )
          return q(c.name) + ' = CONVERT(binary(8), ' + b.bind(val) + ', 1)'
        if (isBinary(c.type)) {
          if (c.pk) throw new Error(tr('二进制主键不支持行编辑'))
          return ''
        }
        const key = e === 'postgres' && /^(json|xml)$/i.test(c.type) ? q(c.name) + '::text' : q(c.name)
        // Do not inherit case/accent-insensitive collation for an optimistic
        // concurrency token. Retain a plain PK predicate for the index lookup.
        if (typeof val === 'string') {
          const exact = (lhs: string, bind: (p: string) => string = (p) => p) => {
            const indexed = c.pk ? key + ' = ' + b.bind(val) + ' AND ' : ''
            return indexed + lhs + ' = ' + bind(b.bind(val))
          }
          if (e === 'sqlite') return exact(key + ' COLLATE BINARY')
          if (e === 'sqlserver' && /^(?:n?(?:var)?char|n?text|xml)\b/i.test(c.type))
            return exact(
              'CONVERT(varbinary(max),CONVERT(nvarchar(max),' + key + '))',
              (v) => 'CONVERT(varbinary(max),' + v + ')',
            )
          if (e === 'oracle' && /^n?clob\b/i.test(c.type))
            return lobCompare(key, c.type, b.bind(val)) + ' = 0'
          if (isMysql(e) && /^(?:var)?char\b|^(?:tiny|medium|long)?text\b|^(?:enum|set)\b/i.test(c.type))
            return exact(
              'CAST(CONVERT(' + key + ' USING utf8mb4) AS BINARY)',
              (v) => 'CAST(' + v + ' AS BINARY)',
            )
          if (e === 'duckdb' && /^(?:text|varchar|char|json)\b/i.test(c.type))
            return exact(`encode(CAST(${key} AS VARCHAR))`, (v) => `encode(${v})`)
          if (e === 'cockroachdb' && /^(?:text|varchar|character varying|string)\b/i.test(c.type))
            return exact(`CAST(${key} AS BYTES)`, (v) => `CAST(${v} AS STRING)::BYTES`)
          if (e === 'postgres' && /^(?:text|varchar|character varying|citext|xml|json)\b/i.test(c.type))
            return exact(q(c.name) + '::text COLLATE "C"')
        }
        return `${key} = ${b.bind(val)}`
      })
      .filter(Boolean)
    if (!where.length) throw new Error(tr('无法唯一标识行'))
    sql += ' WHERE ' + where.join(' AND ')
  }
  return { sql, params: b.values }
}
export function insertScript(e: Engine, table: string, fields: string[], rows: Cell[][], schema?: SqlScope) {
  const prefix = `INSERT INTO ${tableName(e, table, schema)} (${fields.map((n) => quote(e, n)).join(', ')}) VALUES `
  return rows.map((row) => prefix + '(' + row.map((val) => literal(e, val)).join(', ') + ');').join('\n')
}
