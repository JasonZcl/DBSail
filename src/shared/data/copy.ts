import { tr } from '../i18n'
import { createSql, newColumn, allowedType } from '../catalog/design'
import { isOceanBase, isPg, type Cell, type Column, type CopyColumn, type Engine } from '../model'
import { type SqlScope, isBinary, isMysql } from '../sql/statements'

// Only emit the target engine's known types. Unknown source types and time
// zones are carried as text instead of interpolating DB metadata into DDL.
function textType(e: Engine, pk = false) {
  if (e === 'firebird') return pk ? 'VARCHAR(255)' : 'VARCHAR(4096)'
  if (e === 'sqlserver') return pk ? 'NVARCHAR(255)' : 'NVARCHAR(MAX)'
  if (e === 'oracle') return pk ? 'VARCHAR2(255 CHAR)' : 'CLOB'
  return isMysql(e) ? (pk ? 'VARCHAR(255)' : 'LONGTEXT') : 'TEXT'
}
function realType(e: Engine) {
  if (e === 'oracle') return 'BINARY_DOUBLE'
  if (e === 'sqlserver') return 'FLOAT'
  return isMysql(e) ? 'DOUBLE' : e === 'sqlite' ? 'REAL' : 'DOUBLE PRECISION'
}
function boolType(e: Engine) {
  return e === 'sqlserver' ? 'BIT' : e === 'oracle' ? 'NUMBER(1)' : 'BOOLEAN'
}
function mapType(e: Engine, c: Column, source?: Engine) {
  const t = c.type
    .toUpperCase()
    .trim()
    .replace(/^LOWCARDINALITY\((.*)\)$/, '$1')
    .replace(/^NULLABLE\((.*)\)$/, '$1')
  const text = textType(e, c.pk)
  const integer = e === 'sqlite' ? 'INTEGER' : e === 'oracle' ? 'NUMBER(19)' : 'BIGINT'
  if (source && isOceanBase(source) && isOceanBase(e) && t.startsWith('VECTOR(') && allowedType(e, t))
    return t
  if (source === 'questdb') {
    if (/^(?:BYTE|SHORT|LONG)$/.test(t)) return integer
    // QuestDB DATE has millisecond precision. Other dialects' DATE types
    // would silently discard the time part. Keep the original PGWire text.
    if (t === 'DATE' || t === 'TIMESTAMP_NS') return text
  }
  if (isBinary(t) || /\[\d*\]$/.test(t)) return text
  if (/^(?:U?HUGEINT|U?INT(?:128|256))$/.test(t)) return text
  if (/^(?:UBIGINT|UINT64)$/.test(t)) return e === 'sqlite' ? 'TEXT' : 'DECIMAL(20,0)'
  if (/^(?:U?INT(?:8|16|32|64)|U(?:TINYINT|SMALLINT|INTEGER))$/.test(t)) return integer
  if (/^(?:BIGINT|INT8)\b.*UNSIGNED/.test(t)) return e === 'sqlite' ? 'TEXT' : 'DECIMAL(20,0)'
  if (/^(?:INT|INTEGER|BIGINT|SMALLINT|MEDIUMINT|TINYINT|INT[248]|SERIAL|BIGSERIAL)\b/.test(t)) return integer
  if (/^BOOL(?:EAN)?$/.test(t) || (source === 'sqlserver' && t === 'BIT')) return boolType(e)
  if (/^(?:DOUBLE|FLOAT|REAL|BINARY_DOUBLE|BINARY_FLOAT)/.test(t)) return realType(e)
  if (/^(?:NUMERIC|DECIMAL|NUMBER|MONEY|SMALLMONEY)/.test(t)) {
    if (e === 'sqlite') return 'TEXT'
    const precise = t
      .replace(/\s/g, '')
      .replace(/^NUMBER\((\d+)\)$/, 'NUMBER($1,0)')
      .replace(/^(?:NUMERIC|NUMBER)/, 'DECIMAL')
      .replace(/^(SMALL)?MONEY$/, 'DECIMAL(19,4)')
    if (allowedType(e, precise)) return precise
    if (e === 'oracle' && /^(NUMBER|NUMERIC)$/.test(t)) return 'NUMBER'
    return isPg(e) ? 'NUMERIC' : text
  }
  const chars = /^(?:CHARACTER VARYING|N?VARCHAR2?)\((\d+)(?: CHAR| BYTE)?\)$/.exec(t)
  if (chars) {
    const size =
      e === 'oracle'
        ? 'VARCHAR2(' + chars[1] + ' CHAR)'
        : (e === 'sqlserver' ? 'N' : '') + 'VARCHAR(' + chars[1] + ')'
    if (allowedType(e, size)) return size
  }
  if (t === 'DATE' && source === 'oracle')
    return e === 'sqlserver'
      ? 'DATETIME2(7)'
      : isPg(e) || e === 'duckdb'
        ? 'TIMESTAMP'
        : isMysql(e)
          ? 'DATETIME'
          : text
  if (t === 'DATE') return 'DATE'
  if (t === 'UUID' || t === 'UNIQUEIDENTIFIER')
    return e === 'sqlserver'
      ? 'UNIQUEIDENTIFIER'
      : e === 'oracle'
        ? 'VARCHAR2(64 CHAR)'
        : isPg(e) || e === 'duckdb'
          ? 'UUID'
          : 'VARCHAR(64)'
  if (/^(?:DATETIME2?|TIMESTAMP)(?:\(\d\))?(?: WITHOUT TIME ZONE)?$/.test(t)) {
    if (e === 'oracle') return 'TIMESTAMP(9)'
    if (e === 'sqlserver' && !/\([89]\)/.test(t)) return 'DATETIME2(7)'
  }
  if (
    (isPg(e) || e === 'duckdb' || e === 'firebird') &&
    /^(?:DATETIME|TIMESTAMP(?: WITHOUT TIME ZONE)?)$/.test(t)
  )
    return 'TIMESTAMP'
  if ((isPg(e) || e === 'duckdb') && t === 'TIMESTAMP WITH TIME ZONE') return 'TIMESTAMPTZ'
  return text
}
export function copyColumns(e: Engine, columns: Column[], source?: Engine): CopyColumn[] {
  const keepKey = !columns.some((c) => c.pk && isBinary(c.type))
  return columns.map((c) => ({
    name: c.name,
    type: source === e && allowedType(e, c.type.toUpperCase()) ? c.type.toUpperCase() : mapType(e, c, source),
    primary: keepKey && c.pk,
    required: !c.nullable,
  }))
}

export function fileColumns(e: Engine, names: string[], rows: Cell[][]): CopyColumn[] {
  const text = textType(e)
  return names.map((name, i) => {
    let type = text
    const values = rows.map((r) => r[i]).filter((v) => v !== null)
    if (values.length) {
      if (values.every((v) => typeof v === 'boolean')) type = boolType(e)
      else if (values.every((v) => typeof v === 'number' && Number.isSafeInteger(v)))
        type = e === 'sqlite' ? 'INTEGER' : e === 'oracle' ? 'NUMBER(19)' : 'BIGINT'
      else if (values.every((v) => typeof v === 'number')) type = realType(e)
    }
    return { name, type, primary: false, required: false }
  })
}

export function copySql(e: Engine, name: string, columns: CopyColumn[], schema?: SqlScope) {
  if (!columns.length || columns.length > 1000) throw new Error(tr('请至少选择一列，且不超过 1,000 列'))
  for (const n of [name, ...columns.map((c) => c.name)]) {
    if (n.trim() !== n) throw new Error(tr('请去除名称首尾的空白'))
    if (e === 'postgres' && new TextEncoder().encode(n).length > 63)
      throw new Error(n + tr(' 超过 PostgreSQL 的标识符长度限制'))
    if (isMysql(e) && [...n].length > 64) throw new Error(n + tr(' 超过 64 个字符'))
  }
  const draft = columns.map((c) => {
    if (isBinary(c.type)) throw new Error(tr('不能直接传输二进制列'))
    if (c.primary && (c.type === 'CLOB' || c.type === 'NVARCHAR(MAX)'))
      throw new Error(tr('主键请使用有长度限制的文本类型'))
    if (isMysql(e) && c.primary && c.type.endsWith('TEXT'))
      throw new Error(tr('MySQL 文本主键请使用 VARCHAR 类型'))
    // Explicit assignments avoid adding defaults, references or AUTO
    // attributes from a serialized request.
    return { ...newColumn(e), name: c.name, type: c.type, primary: c.primary, required: c.required }
  })
  return createSql(e, name, draft, schema)
}
