import { tr } from '../i18n'
import { isOceanBase, isPg, queryOnly, type Engine } from '../model'
import { type SqlScope, quote, literal, isMysql, isNumeric, tableName } from '../sql/statements'

export interface DraftColumn {
  name: string
  type: string
  primary: boolean
  auto: boolean
  required: boolean
  unique: boolean
  value: string
  ref: string
  target: string
}
const mysqlTypes = [
  'INT',
  'VARCHAR(255)',
  'VARCHAR(64)',
  'TEXT',
  'BIGINT',
  'SMALLINT',
  'TINYINT',
  'DECIMAL(12,2)',
  'DOUBLE',
  'BOOLEAN',
  'DATE',
  'TIME',
  'DATETIME',
  'TIMESTAMP',
  'LONGTEXT',
  'JSON',
  'BLOB',
]
const oceanBaseTypes = [
  ...mysqlTypes,
  'VECTOR(3)',
  'VECTOR(128)',
  'VECTOR(384)',
  'VECTOR(768)',
  'VECTOR(1024)',
  'VECTOR(1536)',
]
const pgTypes = [
  'INTEGER',
  'TEXT',
  'VARCHAR(255)',
  'VARCHAR(64)',
  'BIGINT',
  'SMALLINT',
  'NUMERIC(12,2)',
  'DOUBLE PRECISION',
  'BOOLEAN',
  'DATE',
  'TIME',
  'TIMESTAMP',
  'TIMESTAMPTZ',
  'NUMERIC',
  'UUID',
  'JSONB',
  'JSON',
  'BYTEA',
]
export const fieldTypes: Record<Engine, string[]> = {
  sqlite: [
    'INTEGER',
    'TEXT',
    'REAL',
    'NUMERIC',
    'BOOLEAN',
    'DATE',
    'DATETIME',
    'BLOB',
    'VARCHAR(255)',
    'DECIMAL(12,2)',
  ],
  mysql: mysqlTypes,
  mariadb: mysqlTypes,
  tidb: mysqlTypes,
  oceanbase: oceanBaseTypes,
  seekdb: oceanBaseTypes,
  postgres: pgTypes,
  cockroachdb: pgTypes,
  duckdb: [
    'INTEGER',
    'VARCHAR',
    'TEXT',
    'VARCHAR(255)',
    'BIGINT',
    'SMALLINT',
    'TINYINT',
    'UBIGINT',
    'UINTEGER',
    'USMALLINT',
    'UTINYINT',
    'HUGEINT',
    'UHUGEINT',
    'DECIMAL(12,2)',
    'DOUBLE',
    'DOUBLE PRECISION',
    'BOOLEAN',
    'DATE',
    'TIME',
    'TIMESTAMP',
    'TIMESTAMPTZ',
    'UUID',
    'JSON',
    'BLOB',
  ],
  clickhouse: ['Int64', 'String'],
  redis: [],
  mongodb: [],
  elasticsearch: [],
  opensearch: [],
  neo4j: [],
  prometheus: [],
  firebird: [
    'INTEGER',
    'VARCHAR(255)',
    'VARCHAR(64)',
    'VARCHAR(4096)',
    'BIGINT',
    'SMALLINT',
    'INT128',
    'DECIMAL(18,4)',
    'DECIMAL(12,2)',
    'DOUBLE PRECISION',
    'BOOLEAN',
    'DATE',
    'TIME',
    'TIMESTAMP',
    'BLOB',
    'BLOB SUB_TYPE TEXT',
  ],
  questdb: ['SYMBOL', 'VARCHAR', 'TIMESTAMP', 'LONG', 'DOUBLE'],
  sqlserver: [
    'INT',
    'NVARCHAR(255)',
    'NVARCHAR(64)',
    'NVARCHAR(MAX)',
    'BIGINT',
    'SMALLINT',
    'TINYINT',
    'BIT',
    'DECIMAL(18,2)',
    'FLOAT',
    'REAL',
    'DATE',
    'DATETIME',
    'DATETIME2(7)',
    'DATETIMEOFFSET(7)',
    'TIME(7)',
    'UNIQUEIDENTIFIER',
    'VARBINARY(MAX)',
  ],
  oracle: [
    'NUMBER(19)',
    'VARCHAR2(255 CHAR)',
    'VARCHAR2(64 CHAR)',
    'VARCHAR2(4000 CHAR)',
    'CLOB',
    'NUMBER',
    'NUMBER(1)',
    'NUMBER(12,2)',
    'BINARY_DOUBLE',
    'DATE',
    'TIMESTAMP',
    'TIMESTAMP(9)',
    'TIMESTAMP WITH TIME ZONE',
    'BLOB',
    'RAW(16)',
  ],
}
export function newColumn(engine: Engine, pk = false): DraftColumn {
  return {
    name: pk ? (engine === 'oracle' ? 'ID' : 'id') : '',
    type: fieldTypes[engine][pk ? 0 : 1] ?? '',
    primary: pk,
    required: pk,
    auto: pk && engine !== 'duckdb' && !queryOnly(engine),
    unique: false,
    value: '',
    ref: '',
    target: '',
  }
}
function check(name: string) {
  if (!name.trim()) throw new Error(tr('请填写对象和字段名称'))
  if (/[\x00-\x1f]/.test(name)) throw new Error(tr('名称中不能包含控制字符'))
  return name.trim()
}
export function allowedType(e: Engine, type: string) {
  if (fieldTypes[e].includes(type)) return true
  if (isOceanBase(e)) {
    const n = /^VECTOR\(([1-9]\d{0,4})\)$/.exec(type)
    if (n) return Number(n[1]) <= 16000
  }
  if (e === 'sqlserver') {
    const n = /^NVARCHAR\(([1-9]\d{0,3})\)$/.exec(type)
    if (n) return Number(n[1]) <= 4000
    if (/^(?:TIME|DATETIME2|DATETIMEOFFSET)\([0-7]\)$/.test(type)) return true
  }
  if (e === 'oracle') {
    const n = /^VARCHAR2\(([1-9]\d{0,3})(?: CHAR| BYTE)?\)$/.exec(type)
    if (n) return Number(n[1]) <= 4000
    const p = /^NUMBER\(([1-9]\d?)\)$/.exec(type)
    if (p) return Number(p[1]) <= 38
    if (/^TIMESTAMP\([0-9]\)(?: WITH TIME ZONE)?$/.test(type)) return true
  }
  const decimal = /^(?:DECIMAL|NUMERIC|NUMBER)\(([1-9]\d?),(\d{1,2})\)$/.exec(type)
  if (decimal) {
    if (type.startsWith('NUMBER') && e !== 'oracle') return false
    const limited = e === 'firebird' || e === 'duckdb' || e === 'sqlserver' || e === 'oracle'
    return +decimal[1] <= (limited ? 38 : 65) && +decimal[2] <= Math.min(+decimal[1], limited ? 38 : 30)
  }
  const varchar = /^VARCHAR\(([1-9]\d{0,3})\)$/.exec(type)
  return !!varchar && +varchar[1] <= 4096
}
export function columnDef(e: Engine, c: DraftColumn) {
  if (!allowedType(e, c.type)) throw new Error(tr('请选择有效的字段类型'))
  if (c.type.startsWith('VECTOR(') && (c.primary || c.unique || c.ref))
    throw new Error(tr('向量列不能用作主键、唯一键或外键'))
  if (c.auto && e === 'duckdb') throw new Error(tr('DuckDB 请使用序列和 DEFAULT nextval 设置自动编号'))
  if (c.auto && (!c.primary || !/^(INTEGER|INT|BIGINT|SMALLINT|NUMBER\(\d+\))$/i.test(c.type)))
    throw new Error(tr('自动编号需要整数主键'))
  let def = quote(e, check(c.name)) + ' ' + c.type
  if (c.auto)
    def +=
      e === 'sqlite'
        ? ' PRIMARY KEY AUTOINCREMENT'
        : e === 'sqlserver'
          ? ' IDENTITY(1,1)'
          : isPg(e) || e === 'oracle' || e === 'firebird'
            ? ' GENERATED BY DEFAULT AS IDENTITY'
            : ' AUTO_INCREMENT'
  const constraints =
    ((c.required || c.primary) && !(c.auto && e === 'sqlite') ? ' NOT NULL' : '') +
    (c.unique && !c.primary ? ' UNIQUE' : '')
  if (e !== 'oracle' && e !== 'firebird') def += constraints
  if (!c.auto && c.value !== '') {
    const text = c.value.trim()
    if (e === 'sqlserver' && /^CURRENT_(DATE|TIME)$/i.test(text))
      def += ' DEFAULT CONVERT(' + text.slice(8).toLowerCase() + ',GETDATE())'
    else if (e === 'oracle' && /^CURRENT_TIME$/i.test(text))
      throw new Error(tr('Oracle 时间默认值请选 CURRENT_TIMESTAMP'))
    else if (/^CURRENT_(TIMESTAMP|DATE|TIME)$/i.test(text)) def += ' DEFAULT ' + text.toUpperCase()
    else if (isNumeric(c.type) && /^-?[0-9]+(?:\.\d+)?$/.test(text)) def += ' DEFAULT ' + text
    else if (['BOOLEAN', 'BIT'].includes(c.type) && /^(true|false)$/i.test(text))
      def += ' DEFAULT ' + literal(e, /^true$/i.test(text))
    else def += ' DEFAULT ' + literal(e, c.value)
  }
  return e === 'oracle' || e === 'firebird' ? def + constraints : def
}
export function createSql(e: Engine, name: string, columns: DraftColumn[], schema?: SqlScope) {
  if (queryOnly(e)) throw new Error(tr('当前引擎仅支持只读查询'))
  const q = (s: string) => quote(e, check(s))
  const t = tableName(e, check(name), schema)
  if (!columns.length) throw new Error(tr('至少需要一个字段'))
  if (new Set(columns.map((c) => c.name.trim().toLowerCase())).size !== columns.length)
    throw new Error(tr('字段名不能重复'))
  const pk = columns.filter((c) => c.primary)
  if (columns.some((c) => c.auto) && pk.length !== 1) throw new Error(tr('自动编号只适用于单列主键'))
  const defs = columns.map((c) => columnDef(e, c))
  if (pk.length && !(e === 'sqlite' && pk[0].auto))
    defs.push('PRIMARY KEY (' + pk.map((c) => q(c.name)).join(', ') + ')')
  for (const c of columns)
    if (c.ref)
      defs.push(
        'FOREIGN KEY (' +
          q(c.name) +
          ') REFERENCES ' +
          tableName(e, check(c.ref), e === 'sqlite' || e === 'duckdb' ? undefined : schema) +
          ' (' +
          q(c.target) +
          ')',
      )
  return `CREATE TABLE ${t} (\n  ${defs.join(',\n  ')}\n)${isMysql(e) && !isOceanBase(e) ? ' ENGINE=InnoDB' : ''};`
}
export type Operation = 'add' | 'rename' | 'drop' | 'index' | 'rename-table'
export function alterSql(
  e: Engine,
  name: string,
  op: Operation,
  field: DraftColumn,
  selected: string[],
  target: string,
  unique: boolean,
  schema?: SqlScope,
) {
  if (queryOnly(e)) throw new Error(tr('当前引擎仅支持只读查询'))
  const q = (s: string) => quote(e, check(s))
  const t = tableName(e, check(name), schema),
    prefix = `ALTER TABLE ${t} `
  if (op === 'add') {
    if ((e === 'sqlite' || e === 'duckdb') && field.unique)
      throw new Error(tr('请在新增字段后再创建唯一索引'))
    if (e === 'duckdb' && field.required) throw new Error(tr('DuckDB 请在新增字段后再设置非空约束'))
    return prefix + (e === 'sqlserver' || e === 'oracle' ? 'ADD ' : 'ADD COLUMN ') + columnDef(e, field) + ';'
  }
  if (e === 'sqlserver' && (op === 'rename-table' || op === 'rename')) {
    if (op === 'rename' && !selected.length) throw new Error(tr('请选择字段'))
    const object = op === 'rename' ? t + '.' + q(selected[0]) : t
    q(target)
    return (
      'EXEC sys.sp_rename ' +
      literal(e, object) +
      ', ' +
      literal(e, check(target)) +
      (op === 'rename' ? ", N'COLUMN'" : '') +
      ';'
    )
  }
  if (e === 'firebird' && op === 'rename-table') throw Error(tr('Firebird 不支持直接重命名表。'))
  if (e === 'firebird' && op === 'rename' && selected.length)
    return prefix + 'ALTER COLUMN ' + q(selected[0]) + ' TO ' + q(target) + ';'
  if (op === 'rename-table') return prefix + 'RENAME TO ' + q(target) + ';'
  if (!selected.length) throw new Error(tr('请选择字段'))
  if (op === 'drop') return prefix + 'DROP COLUMN ' + q(selected[0]) + ';'
  if (op === 'rename') return prefix + 'RENAME COLUMN ' + q(selected[0]) + ' TO ' + q(target) + ';'
  // SQLite qualifies the index name, and expects an unqualified table.
  const index = e === 'sqlite' ? tableName(e, check(target), schema) : q(target)
  const table = e === 'sqlite' ? q(name) : t
  return `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${index} ON ${table} (${selected.map(q).join(', ')});`
}
