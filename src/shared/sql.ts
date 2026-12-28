import type { Engine, Table, Cell, Change, Browse, Column, ParamValue } from './model'
import { isMysql, isPg, operators } from './model'
export { isMysql } from './model'

export function quote(e: Engine, name: string) {
  if (!name || name.includes('\0')) throw new Error('无效的数据库对象名称')
  const q = isMysql(e) ? '`' : '"'
  if (e === 'clickhouse') name = name.replaceAll('\\', '\\\\')
  return q + name.replaceAll(q, q + q) + q
}
export function literal(e: Engine, v: Cell) {
  if (v === null) return 'NULL'
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('数字超出范围')
    return String(v)
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (v.includes('\0')) throw new Error('文本中包含空字符，无法导出为 SQL')
  return "'" + (isMysql(e) || e === 'clickhouse' ? v.replaceAll('\\', '\\\\') : v).replaceAll("'", "''") + "'"
}

interface Parameter {
  name: string
  from: number
  to: number
}
export interface Statement {
  sql: string
  from: number
  to: number
  words: string[]
  params: Parameter[]
}
// Keep original offsets for editor selection and errors. Ignore semicolons inside
// quoted identifiers, comments and PostgreSQL functions. SQLite trigger blocks
// and DELIMITER directives need their own terminator.
export function splitSql(source: string, engine: Engine = 'sqlite'): Statement[] {
  const out: Statement[] = []
  const mysql = isMysql(engine)
  const pg = isPg(engine) || engine === 'duckdb'
  const clickhouse = engine === 'clickhouse'
  let start = 0,
    i = 0,
    depth = 0,
    block = 0,
    delimiter = ';'
  let params: Parameter[] = []
  let words: string[] = [],
    content = false,
    trigger = false
  const push = (end: number, next: number) => {
    const raw = source.slice(start, end)
    if (content && raw.trim()) {
      const from = start + raw.length - raw.trimStart().length
      out.push({
        sql: raw.trim(),
        from,
        to: end,
        words,
        params: params.map((p) => ({ name: p.name, from: p.from - from, to: p.to - from })),
      })
    }
    params = []
    start = next
    content = false
    words = []
    block = 0
    trigger = false
    depth = 0
  }
  while (i < source.length) {
    const c = source[i],
      n = source[i + 1]
    if (/\s/.test(c)) {
      i++
      continue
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
        if (pg && source[i] === '/' && source[i + 1] === '*') {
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
    if (c === "'" || c === '"' || (c === '`' && !pg) || (c === '[' && engine === 'sqlite')) {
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
          if (source[i] === end && end !== ']') {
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
      if (!depth) words.push(token)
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
  const command = verb(s)
  // EXPLAIN ANALYZE can execute the statement. MySQL-compatible servers
  // may also execute the contents of version-specific block comments.
  if (s.words.includes('EXECUTABLE_COMMENT') || s.words.includes('INTO')) return false
  if (
    command === 'EXPLAIN' &&
    s.words.some((word) => ['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'MERGE'].includes(word))
  )
    return false
  return ['SELECT', 'SHOW', 'EXPLAIN', 'DESCRIBE', 'DESC', 'VALUES', 'TABLE'].includes(command)
}
export function warning(s: Statement, production: boolean): string | undefined {
  const cmd = verb(s)
  if (
    s.words.includes('EXECUTABLE_COMMENT') ||
    ['DROP', 'TRUNCATE', 'ALTER', 'REPLACE', 'ATTACH', 'DETACH'].includes(cmd)
  )
    return '涉及对象或数据变更'
  if (['DELETE', 'UPDATE'].includes(cmd) && !s.words.includes('WHERE'))
    return '没有 WHERE 条件，可能影响整张表'
  if (production && (!isRead(s) || s.words[0] === 'WITH')) return '将在生产环境执行变更'
}
export function isDDL(s: Statement) {
  return ['CREATE', 'DROP', 'RENAME', 'ALTER', 'TRUNCATE', 'REINDEX', 'COMMENT'].includes(verb(s))
}
export function isNumeric(type: string) {
  type = type.replace(/^LowCardinality\((.*)\)$/i, '$1').replace(/^Nullable\((.*)\)$/i, '$1')
  return (
    !/\[\d*\]$/.test(type) &&
    /^(?:u?(?:tiny|small|medium|big|huge)?int(?:eger|2|4|8|16|32|64|128|256)?|decimal(?:32|64|128|256)?|numeric|float(?:4|8|32|64)?|double|real|number|money|(?:big|small)?serial)\b/i.test(
      type,
    )
  )
}
export function isBinary(type: string) {
  return /blob|binary|bytea|^bytes$|^image$/i.test(type)
}
export function asCell(col: Column, input: string): Cell {
  if (isNumeric(col.type)) {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(input.trim()))
      throw new Error(`${col.name} 需要填写数字`)
    if (/int/i.test(col.type) && !/^[+-]?\d+$/.test(input.trim())) throw new Error(`${col.name} 需要整数`)
    return input.trim()
  }
  if (/^bool/i.test(col.type)) {
    if (!/^(true|false|1|0)$/i.test(input)) throw new Error(`${col.name} 需要 true 或 false`)
    return /true|1/i.test(input)
  }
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
    return isPg(this.engine) || this.engine === 'duckdb' ? '$' + this.values.length : '?'
  }
  q(s: string) {
    return quote(this.engine, s)
  }
}
export function bindStatement(engine: Engine, s: Statement, parameters: ParamValue[] = []) {
  if (!s.params.length) return { sql: s.sql, values: [] as Cell[] }
  const values = new Map(parameters.map((p) => [p.name, p.value]))
  if (values.size !== parameters.length) throw new Error('参数名不能重复')
  let sql = '',
    pos = 0
  const bind = new Binder(engine),
    numbers = new Map<string, string>()
  for (const p of s.params) {
    if (!values.has(p.name)) throw new Error('缺少 SQL 参数 :' + p.name)
    let marker = numbers.get(p.name)
    if (!marker) {
      const value = values.get(p.name)!
      marker = bind.bind(value)
      // CockroachDB cannot infer a standalone placeholder's type (SELECT :city).
      // Type only user parameters. Generated predicates and writes can infer their
      // types from the target column, including DECIMAL and UUID.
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
    if (isPg(engine) || engine === 'duckdb' || engine === 'clickhouse') numbers.set(p.name, marker)
    sql += s.sql.slice(pos, p.from) + marker
    pos = p.to
  }
  return { sql: sql + s.sql.slice(pos), values: bind.values }
}
export function findColumn(table: Table, name: string) {
  const col = table.columns.find((c) => c.name === name)
  if (!col) throw new Error(`表 ${table.name} 中找不到列 ${name}，请刷新结构`)
  return col
}
export function textMatch(
  e: Engine,
  key: string,
  value: string,
  start: boolean,
  bind: (value: string) => string,
) {
  if (e === 'clickhouse')
    return `positionCaseInsensitiveUTF8(toString(${key}), ${bind(value)}) ${start ? '= 1' : '> 0'}`
  const type = isMysql(e) ? 'CHAR' : 'TEXT'
  const expr = bind((start ? '' : '%') + value.replace(/[!_%]/g, '!$&') + '%')
  return `LOWER(CAST(${key} AS ${type})) LIKE LOWER(${expr}) ESCAPE '!'`
}
export function pageSql(e: Engine, t: Table, p: Browse, preview = false) {
  const b = new Binder(e, preview),
    q = (s: string) => b.q(s)
  const clauses: string[] = []
  const like = (col: string, value: string, start = false) =>
    textMatch(e, q(col), value, start, (v) => b.bind(v))
  if (p.search) {
    const matches = t.columns.filter((c) => !isBinary(c.type)).map((c) => like(c.name, p.search))
    if (matches.length) clauses.push('(' + matches.join(' OR ') + ')')
  }
  for (const f of p.filters) {
    if (!Object.hasOwn(operators, f.op)) throw new Error('未知筛选条件')
    findColumn(t, f.column)
    const k = q(f.column)
    if (f.op === 'isnull' || f.op === 'notnull')
      clauses.push(k + (f.op === 'isnull' ? ' IS NULL' : ' IS NOT NULL'))
    else if (f.op === 'contains' || f.op === 'starts')
      clauses.push(like(f.column, f.value, f.op === 'starts'))
    else
      clauses.push(
        `${k} ${{ eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }[f.op]} ${b.bind(f.value)}`,
      )
  }
  const base = ` FROM ${q(t.name)}` + (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '')
  const keys = t.columns.filter((c) => c.pk && c.name !== p.sort?.column).map((c) => q(c.name))
  if (p.sort) {
    findColumn(t, p.sort.column)
    keys.unshift(q(p.sort.column) + (p.sort.desc ? ' DESC' : ' ASC'))
  }
  const order = keys.length ? ' ORDER BY ' + keys.join(', ') : ''
  if (
    !Number.isSafeInteger(p.offset) ||
    !Number.isSafeInteger(p.size) ||
    p.size < 1 ||
    p.size > 50000 ||
    p.offset < 0
  )
    throw new Error('分页范围无效')
  return {
    count: 'SELECT COUNT(*)' + base,
    all: (columns: string[]) =>
      'SELECT ' + columns.map((name) => q(findColumn(t, name).name)).join(', ') + base + order,
    sql:
      'SELECT ' +
      t.columns.map((c) => q(c.name)).join(', ') +
      base +
      order +
      ` LIMIT ${p.size} OFFSET ${p.offset}`,
    params: b.values,
  }
}
export function changeSql(e: Engine, table: Table, change: Change, preview = false) {
  if (table.kind !== 'table') throw new Error('视图仅支持浏览')
  const b = new Binder(e, preview),
    q = (s: string) => b.q(s),
    target = q(table.name)
  const names = Object.keys(change.values)
  for (const name of names) {
    const col = findColumn(table, name)
    if (col.generated || isBinary(col.type)) throw new Error(`${name} 是生成列或二进制列，不能直接编辑`)
  }
  let sql: string
  if (change.action === 'insert') {
    sql =
      `INSERT INTO ${target} ` +
      (names.length
        ? `(${names.map(q).join(', ')}) VALUES (${names.map((n) => b.bind(change.values[n])).join(', ')})`
        : isMysql(e)
          ? '() VALUES ()'
          : 'DEFAULT VALUES')
  } else {
    if (!table.columns.some((c) => c.pk) || change.original?.length !== table.columns.length)
      throw new Error('缺少主键或原始行，请刷新数据')
    if (change.action === 'delete') sql = `DELETE FROM ${target}`
    else if (change.action === 'update' && names.length) {
      sql = `UPDATE ${target} SET ` + names.map((n) => `${q(n)} = ${b.bind(change.values[n])}`).join(', ')
    } else throw new Error('没有可更新的字段')
    // Include the old column values so someone else's edit cannot be overwritten silently.
    const where = table.columns
      .map((c, i) => {
        const val = change.original![i]
        if (val === null) return q(c.name) + ' IS NULL'
        if (isBinary(c.type)) {
          if (c.pk) throw new Error('二进制主键不支持行编辑')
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
    if (!where.length) throw new Error('无法唯一标识行')
    sql += ' WHERE ' + where.join(' AND ')
  }
  return { sql, params: b.values }
}
export function insertScript(e: Engine, table: string, fields: string[], rows: Cell[][]) {
  const prefix = `INSERT INTO ${quote(e, table)} (${fields.map((n) => quote(e, n)).join(', ')}) VALUES `
  return rows.map((row) => prefix + '(' + row.map((val) => literal(e, val)).join(', ') + ');').join('\n')
}
