import { createSql, newColumn, allowedType } from './design'
import { isPg, type Cell, type Column, type CopyColumn, type Engine } from './model'
import { isBinary, isMysql } from './sql'

// Only emit the target engine's known types. Unknown source types and time
// zones are carried as text instead of interpolating DB metadata into DDL.
function mapType(e: Engine, c: Column) {
  const t = c.type
    .toUpperCase()
    .trim()
    .replace(/^LOWCARDINALITY\((.*)\)$/, '$1')
    .replace(/^NULLABLE\((.*)\)$/, '$1')
  const mysql = isMysql(e)
  const text = mysql ? (c.pk ? 'VARCHAR(255)' : 'LONGTEXT') : 'TEXT'
  const integer = e === 'sqlite' ? 'INTEGER' : 'BIGINT'
  if (isBinary(t) || /\[\d*\]$/.test(t)) return text
  if (/^(?:U?HUGEINT|U?INT(?:128|256))$/.test(t)) return text
  if (/^(?:UBIGINT|UINT64)$/.test(t)) return e === 'sqlite' ? 'TEXT' : 'DECIMAL(20,0)'
  if (/^(?:U?INT(?:8|16|32|64)|U(?:TINYINT|SMALLINT|INTEGER))$/.test(t)) return integer
  if (/^(?:BIGINT|INT8)\b.*UNSIGNED/.test(t)) return e === 'sqlite' ? 'TEXT' : 'DECIMAL(20,0)'
  if (/^(?:INT|INTEGER|BIGINT|SMALLINT|MEDIUMINT|TINYINT|INT[248]|SERIAL|BIGSERIAL)\b/.test(t)) return integer
  if (/^BOOL(?:EAN)?$/.test(t)) return 'BOOLEAN'
  if (/^(?:DOUBLE|FLOAT|REAL)/.test(t)) return mysql ? 'DOUBLE' : e === 'sqlite' ? 'REAL' : 'DOUBLE PRECISION'
  if (/^(?:NUMERIC|DECIMAL)/.test(t)) {
    if (e === 'sqlite') return 'TEXT'
    const precise = t.replace(/\s/g, '').replace(/^NUMERIC/, 'DECIMAL')
    if (allowedType(e, precise)) return precise
    return isPg(e) ? 'NUMERIC' : text
  }
  if (/^(?:CHARACTER VARYING|VARCHAR)\(\d+\)$/.test(t)) {
    const size = t.replace('CHARACTER VARYING', 'VARCHAR')
    if (allowedType(e, size)) return size
  }
  if (t === 'DATE') return 'DATE'
  if (t === 'UUID') return isPg(e) || e === 'duckdb' ? 'UUID' : 'VARCHAR(64)'
  if ((isPg(e) || e === 'duckdb') && /^(?:DATETIME|TIMESTAMP(?: WITHOUT TIME ZONE)?)$/.test(t))
    return 'TIMESTAMP'
  if ((isPg(e) || e === 'duckdb') && t === 'TIMESTAMP WITH TIME ZONE') return 'TIMESTAMPTZ'
  return text
}
export function copyColumns(e: Engine, columns: Column[], source?: Engine): CopyColumn[] {
  const keepKey = !columns.some((c) => c.pk && isBinary(c.type))
  return columns.map((c) => ({
    name: c.name,
    type: source === e && allowedType(e, c.type.toUpperCase()) ? c.type.toUpperCase() : mapType(e, c),
    primary: keepKey && c.pk,
    required: !c.nullable,
  }))
}

export function fileColumns(e: Engine, names: string[], rows: Cell[][]): CopyColumn[] {
  const text = isMysql(e) ? 'LONGTEXT' : 'TEXT'
  return names.map((name, i) => {
    let type = text
    const values = rows.map((r) => r[i]).filter((v) => v !== null)
    if (values.length) {
      if (values.every((v) => typeof v === 'boolean')) type = 'BOOLEAN'
      else if (values.every((v) => typeof v === 'number' && Number.isSafeInteger(v)))
        type = e === 'sqlite' ? 'INTEGER' : 'BIGINT'
      else if (values.every((v) => typeof v === 'number'))
        type = isMysql(e) ? 'DOUBLE' : e === 'sqlite' ? 'REAL' : 'DOUBLE PRECISION'
    }
    return { name, type, primary: false, required: false }
  })
}

export function copySql(e: Engine, name: string, columns: CopyColumn[]) {
  if (!columns.length || columns.length > 1000) throw new Error('请至少选择一列，且不超过 1,000 列')
  for (const n of [name, ...columns.map((c) => c.name)]) {
    if (n.trim() !== n) throw new Error('请去除名称首尾的空白')
    if (e === 'postgres' && new TextEncoder().encode(n).length > 63)
      throw new Error(n + ' 超过 PostgreSQL 的标识符长度限制')
    if (isMysql(e) && [...n].length > 64) throw new Error(n + ' 超过 64 个字符')
  }
  const draft = columns.map((c) => {
    if (isBinary(c.type)) throw new Error('不能直接传输二进制列')
    if (isMysql(e) && c.primary && c.type.endsWith('TEXT'))
      throw new Error('MySQL 文本主键请使用 VARCHAR 类型')
    // Explicit assignments avoid adding defaults, references or AUTO
    // attributes from a serialized request.
    return { ...newColumn(e), name: c.name, type: c.type, primary: c.primary, required: c.required }
  })
  return createSql(e, name, draft)
}
