import { tr } from '../../shared/i18n'
import { supportsViewUsage, type Params, type Output, type ViewEvidence } from '../../shared/model'
import type { Driver } from '../drivers/base'
import { maxDependents as limit, viewPaths, type ViewStep } from '../../shared/catalog/viewPaths'

// Internal catalog reads use the same isolation and bounded pool as browsing.
// Only Service resolves a public target id to a database and schema.
export type CatalogRead = Params<'pgBrowse'> & {
  viewTarget?: string
  matchesOnly?: true
  trace?: boolean
  schemas?: string[]
}
export type CatalogReply = (Output<'pgBrowse'> | { matches: Output<'searchObjects'> }) & {
  views?: ViewEvidence
}

const definitionLimit = 65536

export async function viewEvidence(
  db: Driver,
  database: string,
  schema: string,
  table: string,
  trace = false,
  schemas?: string[],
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
    if (trace) return dependentViews(db, database, schema, table, schemas)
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
      if (trace) return await dependentViews(db, database, '', table)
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

// Bound the amount of metadata a dense set of views can return in one
// iteration. A truncated level always results in an explicit partial report.
const edgeLimit = 4096
async function dependentViews(
  db: Driver,
  database: string,
  schema: string,
  table: string,
  schemas?: string[],
): Promise<ViewEvidence> {
  const read: ViewStep = async (sources) => {
    const pg = db.profile.engine === 'postgres'
    const statement = pg
      ? `SELECT DISTINCT n.nspname,t.relname,vn.nspname,v.relname,v.relkind
      FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS s(namespace text,relation text)
      JOIN pg_catalog.pg_namespace n ON n.nspname=s.namespace::name
      JOIN pg_catalog.pg_class t ON t.relnamespace=n.oid AND t.relname=s.relation::name
      JOIN pg_catalog.pg_depend d ON d.refobjid=t.oid
      JOIN pg_catalog.pg_rewrite r ON r.oid=d.objid
      JOIN pg_catalog.pg_class v ON v.oid=r.ev_class
      JOIN pg_catalog.pg_namespace vn ON vn.oid=v.relnamespace
      WHERE d.refclassid='pg_catalog.pg_class'::regclass AND d.classid='pg_catalog.pg_rewrite'::regclass
        AND d.deptype='n' AND r.rulename='_RETURN' AND v.relkind IN ('v','m') AND v.oid<>t.oid
        AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
        AND pg_catalog.has_schema_privilege(vn.oid,'USAGE')
        AND vn.nspname::text IN (SELECT pg_catalog.jsonb_array_elements_text($2::jsonb))
      ORDER BY 3,4,1,2 LIMIT ${edgeLimit + 1}`
      : `SELECT DISTINCT TABLE_SCHEMA,TABLE_NAME,VIEW_SCHEMA,VIEW_NAME
       FROM information_schema.VIEW_TABLE_USAGE
       WHERE VIEW_SCHEMA=? AND TABLE_SCHEMA=? AND TABLE_NAME IN (${sources.map(() => '?').join(',')})
       ORDER BY VIEW_NAME,TABLE_NAME LIMIT ${edgeLimit + 1}`
    const parameters = pg
      ? [
          JSON.stringify(sources.map(({ schema, name }) => ({ namespace: schema, relation: name }))),
          JSON.stringify(schemas ?? [schema]),
        ]
      : [database, database, ...sources.map((x) => x.name)]
    const result = await db.query(statement, parameters, edgeLimit + 1)
    let partial = result.more || result.rows.length > edgeLimit
    const edges = result.rows.slice(0, edgeLimit).flatMap(([fromScope, from, toScope, to, kind]) => {
      if (!pg && (fromScope !== database || toScope !== database)) {
        partial = true
        return []
      }
      return [
        {
          from: { schema: pg ? String(fromScope) : '', name: String(from) },
          to: {
            schema: pg ? String(toScope) : '',
            name: String(to),
            ...(kind === 'm' ? { materialized: true } : {}),
          },
        },
      ]
    })
    return { edges, partial }
  }
  const result = await viewPaths({ schema, name: table }, read)
  return {
    mode: 'catalog',
    items: result.paths.map((path) => ({ name: path.at(-1)!.name, path })),
    partial: result.partial,
  }
}
