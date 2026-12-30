import { hasSchemas } from '../../shared/model'
import type { Catalog, DatabaseDirectory, Profile, SchemaSummary } from '../../shared/model'
import { databaseKey, targetId, sourceId } from '../../shared/connections/connectionScope'
import { catalogReads } from './catalogReads'
import { tr } from '../../shared/i18n'
import { call, RequestError, safeParse } from '../api'
import { get, markDisconnected, set, ns, profileBy, storeItem, useApp, type State } from '../state'

interface Visibility {
  // Keep choices when a grant temporarily disappears. Only 'shown' is displayed.
  selection?: ReadonlySet<string>
  shown?: ReadonlySet<string>
}
export interface DatabaseBranch extends Visibility {
  schemas: SchemaSummary[]
  catalogs: Map<string, Catalog>
}
export interface SourceTree extends Visibility {
  limited?: boolean
  names: string[]
  branches: Map<string, DatabaseBranch>
}

const filterKey = (id: string, database?: string) =>
  'pg-filter.' + (database ? databaseKey(id, database) : id)

function choices(key: string) {
  const initial = safeParse<unknown>(ns(key), undefined)
  if (Array.isArray(initial) && initial.length && initial.every((name) => typeof name === 'string'))
    return new Set<string>(initial)
}
export function selectedSchemas(id: string, database: string) {
  const branch = get().sourceTrees[id]?.branches.get(database)
  return branch ? branch.shown : choices(filterKey(id, database))
}
function visibility(key: string, names: string[], previous?: Visibility): Visibility {
  const selection = previous ? previous.selection : choices(key)
  if (!selection) return {}
  return { selection, shown: new Set(names.filter((name) => selection.has(name))) }
}

export function setVisibility(id: string, names?: string[], database?: string) {
  const tree = get().sourceTrees[id]
  if (!tree) return
  const next = { ...tree }
  const selected = names ? new Set(names) : undefined
  if (database) {
    const branch = tree.branches.get(database)
    if (!branch) return
    next.branches = new Map(tree.branches)
    next.branches.set(database, { ...branch, selection: selected, shown: selected })
  } else next.selection = next.shown = selected
  storeItem(filterKey(id, database), names ?? null)
  set((s) => ({ sourceTrees: { ...s.sourceTrees, [id]: next } }))
}
export function mergeSourceTree(
  trees: State['sourceTrees'],
  source: Profile,
  database: string,
  directory: DatabaseDirectory,
  catalog?: Catalog,
) {
  const id = source.id
  const prev = trees[id]
  // An account may see pg_database in one database but not in another.
  // Only an authoritative listing can remove other branches from this root.
  const known = directory.limited && prev ? prev.names : []
  const names = [...new Set([...known, ...directory.databases, source.database, database])].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: source.engine === 'redis' }),
  )
  const dbFilter = visibility(filterKey(id), names, prev)
  const branches = new Map(prev?.branches)
  const allowed = new Set(names)
  for (const name of branches.keys()) if (!allowed.has(name)) branches.delete(name)
  const catalogs = new Map(branches.get(database)?.catalogs)
  for (const name of catalogs.keys())
    if (hasSchemas(source.engine) && !directory.schemaStats.some((s) => s.name === name))
      catalogs.delete(name)
  if (catalog) catalogs.set(hasSchemas(source.engine) ? catalog.schema : '', catalog)
  const schemas = directory.schemaStats.map((stat) => {
    const seen = catalogs.get(stat.name)
    if (!stat.unloaded || !seen) return stat
    const tables = seen.tables.filter((t) => t.kind === 'table').length
    return { name: stat.name, tables, views: seen.tables.length - tables }
  })
  const schemaFilter = visibility(
    filterKey(id, database),
    schemas.map((s) => s.name),
    branches.get(database),
  )
  branches.set(database, { schemas, catalogs, ...schemaFilter })
  return {
    ...trees,
    [id]: { names, limited: !!directory.limited, ...dbFilter, branches },
  }
}

export async function loadBranch(
  source: Profile,
  database: string,
  schema?: string,
  auto = false,
  force = false,
): Promise<DatabaseBranch> {
  const id = source.id
  return catalogReads.run(id, database, async () => {
    // Recheck the cache after a request ahead of this one finishes.
    const tree = get().sourceTrees[id]
    if (!tree) throw new Error(tr('连接已断开，请重新连接'))
    const current = tree.branches.get(database)
    const target = schema ?? (auto && current?.schemas.length === 1 ? current.schemas[0].name : undefined)
    if (
      !force &&
      current &&
      (hasSchemas(source.engine) ? !target || current.catalogs.has(target) : current.catalogs.has(''))
    )
      return current
    try {
      const { directory, catalog } = await call('pgBrowse', { id, database, schema, auto })
      if (!get().sourceTrees[id]) throw new Error(tr('连接已断开，请重新连接'))
      const sourceTrees = mergeSourceTree(get().sourceTrees, source, database, directory, catalog)
      set({ sourceTrees })
      return sourceTrees[id].branches.get(database)!
    } catch (error) {
      if (
        error instanceof RequestError &&
        (error.code === 'DISCONNECTED' || error.code === 'SOURCE_CHANGED') &&
        error.connection &&
        sourceId(error.connection) === id
      )
        markDisconnected(error.connection, error.code === 'SOURCE_CHANGED')
      throw error
    }
  })
}

export function targetProfiles(s: Pick<State, 'profiles' | 'sourceTrees' | 'catalogs'> = get()) {
  const targets = [...s.profiles]
  const ids = new Set(Object.keys(s.catalogs))
  for (const source of s.profiles) {
    const tree = s.sourceTrees[source.id]
    if (!tree) continue
    for (const [db, branch] of tree.branches)
      for (const schema of branch.catalogs.keys()) ids.add(targetId(source, db, schema))
  }
  for (const id of ids) {
    if (sourceId(id) === id) continue
    const target = profileBy(id)
    if (target) targets.push(target)
  }
  return targets
}
export function useTargets() {
  const profiles = useApp((s) => s.profiles)
  const sourceTrees = useApp((s) => s.sourceTrees)
  const catalogs = useApp((s) => s.catalogs)
  return targetProfiles({ profiles, sourceTrees, catalogs })
}
