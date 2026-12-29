import { tr } from '../shared/i18n'
import { supportsViewUsage, type Params, type Output, type ViewEvidence } from '../shared/model'
import type { Driver } from './drivers/base'

// Internal catalog reads use the same isolation and bounded pool as browsing.
// Only Service resolves a public target id to a database and schema.
export type CatalogRead = Params<'pgBrowse'> & { viewTarget?: string; matchesOnly?: true }
export type CatalogReply = (Output<'pgBrowse'> | { matches: Output<'searchObjects'> }) & {
  views?: ViewEvidence
}

const limit = 300
const definitionLimit = 65536

export async function viewEvidence(
  db: Driver,
  database: string,
  schema: string,
  table: string,
): Promise<ViewEvidence> {
  const engine = db.profile.engine
  if (!supportsViewUsage(engine)) throw Error(tr('不支持的操作'))
  async function catalog(sql: string, params: string[]): Promise<ViewEvidence> {
    const result = await db.query(sql, params, limit + 1)
    return {
      mode: 'catalog',
      items: result.rows.slice(0, limit).map(([name]) => ({ name: String(name) })),
      partial: result.more || result.rows.length > limit,
    }
  }
  if (engine === 'postgres') {
    // The dependency lives on the _RETURN rule. Multiple referenced columns
    // of the same table must produce one link to its dependent view.
    return catalog(
      `SELECT DISTINCT v.relname
       FROM pg_catalog.pg_namespace n
       JOIN pg_catalog.pg_class t ON t.relnamespace=n.oid
       JOIN pg_catalog.pg_depend d ON d.refobjid=t.oid
       JOIN pg_catalog.pg_rewrite r ON r.oid=d.objid
       JOIN pg_catalog.pg_class v ON v.oid=r.ev_class AND v.relnamespace=n.oid
       WHERE n.nspname=$1 AND t.relname=$2 AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
         AND d.refclassid='pg_catalog.pg_class'::regclass AND d.classid='pg_catalog.pg_rewrite'::regclass
         AND d.deptype='n' AND r.rulename='_RETURN' AND v.relkind IN ('v','m') AND v.oid<>t.oid
       ORDER BY v.relname LIMIT ${limit + 1}`,
      [schema, table],
    )
  }
  if (engine === 'mysql') {
    try {
      return await catalog(
        `SELECT DISTINCT VIEW_NAME FROM information_schema.VIEW_TABLE_USAGE
         WHERE VIEW_SCHEMA=? AND TABLE_SCHEMA=? AND TABLE_NAME=?
         ORDER BY VIEW_NAME LIMIT ${limit + 1}`,
        [database, database, table],
      )
    } catch (error) {
      // Older servers don't expose VIEW_TABLE_USAGE. Propagate permission
      // and connection errors instead of treating them as empty results.
      if (![1109, 1146].includes((error as { errno?: number }).errno ?? 0)) throw error
    }
  }

  // Read visible definitions once. Never run the SQL in the view, or issue
  // a query per view. No definitions are saved to history or the workspace.
  const sql =
    engine === 'sqlite'
      ? `SELECT name, CASE WHEN length(sql)<=${definitionLimit} THEN sql END
       FROM main.sqlite_schema WHERE type='view' ORDER BY name`
      : engine === 'duckdb'
        ? `SELECT view_name,CASE WHEN length(sql)<=${definitionLimit} THEN sql END
         FROM duckdb_views() WHERE database_name=current_database() AND schema_name=$1 AND NOT internal ORDER BY view_name`
        : `SELECT TABLE_NAME, CASE WHEN CHAR_LENGTH(VIEW_DEFINITION)<=${definitionLimit} THEN VIEW_DEFINITION END
         FROM information_schema.VIEWS WHERE TABLE_SCHEMA=? ORDER BY TABLE_NAME`
  const args = engine === 'sqlite' ? [] : [engine === 'duckdb' ? schema : database]
  const result = await db.query(sql + ' LIMIT ' + (limit + 1), args, limit + 1)
  const items: ViewEvidence['items'] = []
  let budget = 512 * 1024
  let partial = result.more || result.rows.length > limit
  for (const [name, definition] of result.rows.slice(0, limit)) {
    if (typeof definition !== 'string' || !definition || definition.length > budget) {
      partial = true
      continue
    }
    budget -= definition.length
    items.push({ name: String(name), sql: definition })
  }
  return { mode: 'sql', items, partial }
}
