import { tr } from '../../shared/i18n'
import {
  hasSchemas,
  isMysql,
  isPg,
  type Engine,
  type ObjectQuery,
  type ObjectMatches,
} from '../../shared/model'
import { Binder, limitSelect, pageClause, textMatch } from '../../shared/sql/statements'
import type { Driver } from '../drivers/base'

// Search server catalogs directly. Loading complete schemas (including every
// index, constraint and column) just to find a name is both slow and costly.
// Every select projects namespace, owning table, matched name, object type.
export function objectSearchSql(engine: Engine, database: string, search: ObjectQuery) {
  const b = new Binder(engine)
  const queries: string[] = []
  const objects = search.kind !== 'column'
  const fields = search.kind === 'column' || search.kind === 'all'
  if (isMysql(engine)) {
    if (objects)
      queries.push(`SELECT '' ns,TABLE_NAME rel,TABLE_NAME obj,
       CASE WHEN TABLE_TYPE LIKE '%VIEW%' THEN 'view' ELSE 'table' END typ
      FROM information_schema.TABLES WHERE TABLE_SCHEMA=${b.bind(database)}`)
    if (fields)
      queries.push(`SELECT '' ns,TABLE_NAME rel,COLUMN_NAME obj,'column' typ
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=${b.bind(database)}`)
  } else if (engine === 'duckdb') {
    const where = 'WHERE database_name=current_database() AND NOT internal'
    if (objects) {
      queries.push(
        `SELECT schema_name ns,table_name rel,table_name obj,'table' typ FROM duckdb_tables() ${where}`,
      )
      queries.push(
        `SELECT schema_name ns,view_name rel,view_name obj,'view' typ FROM duckdb_views() ${where}`,
      )
    }
    if (fields)
      queries.push(
        `SELECT schema_name ns,table_name rel,column_name obj,'column' typ FROM duckdb_columns() ${where}`,
      )
  } else if (isPg(engine)) {
    const source = `FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace`
    const where = `WHERE n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema'${engine === 'cockroachdb' ? ",'crdb_internal'" : ''})
       AND c.relkind IN ('r','p','f','v','m') AND pg_catalog.has_schema_privilege(n.oid,'USAGE')`
    if (objects)
      queries.push(`SELECT n.nspname ns,c.relname rel,c.relname obj,
       CASE WHEN c.relkind IN ('v','m') THEN 'view' ELSE 'table' END typ
       ${source} ${where}`)
    if (fields)
      queries.push(`SELECT n.nspname ns,c.relname rel,a.attname obj,'column' typ
       ${source} JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
       ${where} AND a.attnum>0 AND NOT a.attisdropped`)
  } else if (engine === 'clickhouse') {
    if (objects)
      queries.push(`SELECT '' AS ns,name AS rel,name AS obj,if(position(engine,'View')>0,'view','table') AS typ
     FROM system.tables WHERE database=currentDatabase() AND NOT is_temporary`)
    if (fields)
      queries.push(`SELECT '' AS ns,table AS rel,name AS obj,'column' AS typ
     FROM system.columns WHERE database=currentDatabase()`)
  } else if (engine === 'sqlserver') {
    const source = `FROM sys.objects o JOIN sys.schemas s ON s.schema_id=o.schema_id`
    const where =
      "WHERE o.type IN ('U','V') AND o.is_ms_shipped=0 AND s.schema_id<16384 AND s.name NOT IN (N'sys',N'INFORMATION_SCHEMA')"
    if (objects)
      queries.push(
        `SELECT s.name ns,o.name rel,o.name obj,CASE WHEN o.type='V' THEN 'view' ELSE 'table' END typ ${source} ${where}`,
      )
    if (fields)
      queries.push(`SELECT s.name ns,o.name rel,c.name obj,'column' typ
     ${source} JOIN sys.columns c ON c.object_id=o.object_id AND c.is_hidden=0 ${where}`)
  } else if (engine === 'oracle') {
    const source = `FROM all_tab_comments o JOIN all_users u ON u.username=o.owner`
    const where =
      "WHERE o.table_type IN ('TABLE','VIEW','MATERIALIZED VIEW') AND o.table_name NOT LIKE 'BIN$%' AND (u.oracle_maintained='N' OR u.username=USER OR u.username=SYS_CONTEXT('USERENV','CURRENT_SCHEMA'))"
    if (objects)
      queries.push(
        `SELECT o.owner ns,o.table_name rel,o.table_name obj,CASE WHEN o.table_type='TABLE' THEN 'table' ELSE 'view' END typ ${source} ${where}`,
      )
    if (fields)
      queries.push(`SELECT o.owner ns,o.table_name rel,c.column_name obj,'column' typ ${source}
     JOIN all_tab_columns c ON c.owner=o.owner AND c.table_name=o.table_name ${where}`)
  } else throw Error(tr('请选择目标数据库'))
  const lower = engine === 'clickhouse' ? 'lowerUTF8' : 'LOWER'
  const equals = (column: 'obj' | 'rel', term: string) => `${lower}(${column})=${lower}(${b.bind(term)})`
  const match = (column: 'obj' | 'rel', term: string) =>
    search.exact ? equals(column, term) : textMatch(engine, column, term, false, (v) => b.bind(v))
  const conditions = [match('obj', search.term)]
  if (search.owner) conditions.push(match('rel', search.owner))
  if (search.kind === 'table' || search.kind === 'view') conditions.push('typ=' + b.bind(search.kind))
  if (hasSchemas(engine) && search.schemas?.length)
    conditions.push('ns IN (' + search.schemas.map((n) => b.bind(n)).join(',') + ')')
  // Rank before paging. Keep positional binds in SQL order, including the ORDER BY.
  const rank = search.exact
    ? ''
    : `CASE WHEN ${equals('obj', search.term)} THEN 0 WHEN ${textMatch(engine, 'obj', search.term, true, (v) => b.bind(v))} THEN 1 ELSE 2 END, `
  // information_schema can collate Foo and foo equally on a case-sensitive server.
  const tie = isMysql(engine) ? ', HEX(rel), HEX(obj)' : ''
  const sql = `SELECT ns,rel,obj,typ FROM (${queries.join(' UNION ALL ')}) m WHERE ${conditions.join(' AND ')}
   ORDER BY ${rank}CASE WHEN typ='column' THEN 1 ELSE 0 END, ns, rel, obj, typ${tie}`
  const size = search.limit + 1
  return {
    sql:
      search.offset === undefined || search.offset === 0
        ? limitSelect(engine, sql, size)
        : sql + pageClause(engine, search.offset, size, true),
    params: b.values,
  }
}

export async function findObjects(db: Driver, database: string, query: ObjectQuery): Promise<ObjectMatches> {
  const { sql, params } = objectSearchSql(db.profile.engine, database, query)
  const result = await db.query(sql, params, query.limit + 1)
  const items = result.rows.slice(0, query.limit).map(([schema, table, name, kind]) => {
    if (kind !== 'column' && kind !== 'table' && kind !== 'view')
      throw Error(tr('对象不存在，请刷新数据库结构'))
    return { schema: String(schema ?? ''), table: String(table), name: String(name), kind }
  })
  return { items, more: result.more || result.rows.length > query.limit }
}
