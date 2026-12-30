import { hasSchemas, isNonSql } from '../../shared/model'
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  ChevronDown,
  ChevronRight,
  Database,
  Layers,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  SquareTerminal,
  Table2,
  Eye,
} from 'lucide-react'
import { tr } from '../../shared/i18n'
import type { Catalog, Profile, SchemaSummary } from '../../shared/model'
import { targetId, sourceId } from '../../shared/connections/connectionScope'
import { cx } from '../primitives'
import { context, get, openModal, profileBy, useApp, report, type MenuEntry } from '../state'
import { loadBranch, type DatabaseBranch, type SourceTree } from './catalogTree'
import { openTargetQuery, schemaCounts } from '../connections/TargetDialogs'
import { message } from '../api'
import { connect, refresh } from '../workbench'

// Handle refresh on the nearest branch before it bubbles to its source.
export function treeRefresh(read: () => unknown) {
  return (e: KeyboardEvent) => {
    if (e.key !== 'F5') return
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat && !e.nativeEvent.isComposing) read()
  }
}
type RenderObjects = (p: Profile, cat: Catalog, query: string) => ReactNode
function objectSearchEntry(profile: string, database?: string): MenuEntry {
  return {
    text: database === undefined ? tr('在此架构中搜索…') : tr('在此数据库中搜索…'),
    icon: Search,
    run: () =>
      openModal({
        kind: 'objectSearch',
        profile,
        scope: database === undefined ? 'current' : `db:${database}`,
      }),
  }
}
const includes = (name: string, q: string) => name.toLowerCase().includes(q)
function matchesSchema(branch: DatabaseBranch, schema: string, q: string) {
  return (
    includes(schema, q) ||
    branch.catalogs
      .get(schema)
      ?.tables.some((t) => includes(t.name, q) || t.columns.some((c) => includes(c.name, q)))
  )
}
// Filtering unmounts nonmatching rows. Keep expansion choices only for the
// lifetime of this connected source. A filter must never issue a catalog read.
export const TreeExpansion = createContext<Map<string, boolean> | undefined>(undefined)
export function useTreeExpansion(key: string, loaded = true) {
  const choices = useContext(TreeExpansion)
  const [opened, setOpened] = useState(() => (loaded ? choices?.get(key) : undefined))
  function expand(value: boolean) {
    choices?.set(key, value)
    setOpened(value)
  }
  return [opened, expand] as const
}
export function branchMatches(tree: SourceTree, name: string, q: string) {
  if (tree.shown && !tree.shown.has(name)) return false
  if (!q) return true
  const branch = tree.branches.get(name)
  const flat = branch?.catalogs.get('')
  return (
    includes(name, q) ||
    !!branch?.schemas.some(
      (s) => (!branch.shown || branch.shown.has(s.name)) && matchesSchema(branch, s.name, q),
    ) ||
    !!(
      flat &&
      branch &&
      (matchesSchema(branch, '', q) ||
        flat.collections?.some((c) => includes(c.name, q)) ||
        flat.graph?.labels.some((n) => includes(n, q)))
    )
  )
}
function TreeRow({
  label,
  action,
  expanded,
  busy,
  depth,
  active,
  stat,
  filterButton,
  toggle,
  query,
  menu,
}: {
  label: string
  action?: string
  expanded: boolean
  busy: boolean
  depth: 'database' | 'schema'
  active: boolean
  stat?: SchemaSummary
  filterButton?: ReactNode
  toggle: () => void
  query: () => void
  menu: MenuEntry[]
}) {
  const Icon = depth === 'schema' ? Layers : Database
  const sql = (action ?? tr('新建查询')) + ' · ' + label
  return (
    <div
      className={cx('branch pg-node', 'pg-' + depth, active && 'pg-active')}
      onContextMenu={(e) => context(e, menu)}
    >
      <button
        className="pg-expand"
        aria-label={label}
        aria-expanded={expanded}
        aria-busy={busy}
        title={stat ? label + ' · ' + schemaCounts(stat) : label}
        onClick={toggle}
        onKeyDown={(event) => {
          if ((event.key === 'ArrowRight' && !expanded) || (event.key === 'ArrowLeft' && expanded)) {
            event.preventDefault()
            toggle()
          }
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            if (!event.repeat && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing) query()
          }
        }}
      >
        <span className="twisty">
          {busy ? <LoaderCircle className="spin" /> : expanded ? <ChevronDown /> : <ChevronRight />}
        </span>
        <Icon size={15} />
        <span className="tree-title">{label}</span>
        {stat && !stat.unloaded && (
          <small aria-label={schemaCounts(stat)}>
            <Table2 size={12} />
            {stat.tables}
            {stat.views > 0 && (
              <>
                <Eye size={12} />
                {stat.views}
              </>
            )}
          </small>
        )}
      </button>
      {filterButton}
      <button className="hover-more" title={sql} aria-label={sql} onClick={query}>
        <SquareTerminal size={15} />
      </button>
    </div>
  )
}

function EmptyObjects({ profile, create }: { profile: Profile; create: () => void }) {
  const canSearch = useApp((s) => {
    const tree = s.sourceTrees[sourceId(profile.id)]
    const db = tree?.branches.get(profile.database)
    return (
      (tree?.shown?.size ?? tree?.names.length ?? 0) > 1 || (db?.shown?.size ?? db?.schemas.length ?? 0) > 1
    )
  })
  return (
    <div className="pg-empty">
      <span>{hasSchemas(profile.engine) ? tr('当前架构没有表或视图') : tr('此数据库没有表或视图')}</span>
      {(canSearch || !profile.readOnly) && (
        <div className="empty-object-actions">
          {canSearch && (
            <button className="link" onClick={() => openModal({ kind: 'objectSearch', profile: profile.id })}>
              <Search size={12} />
              {tr('搜索对象')}
            </button>
          )}
          {!profile.readOnly && (
            <button className="link" onClick={create}>
              <Plus size={12} />
              {tr('新建表')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function SchemaNode({
  source,
  database,
  stat,
  branch,
  filter,
  auto,
  render,
}: {
  source: Profile
  database: string
  stat: SchemaSummary
  branch: DatabaseBranch
  filter: string
  auto: boolean
  render: RenderObjects
}) {
  const schema = stat.name
  const id = targetId(source, database, schema)
  const active = useApp((s) => s.connection === id)
  const live = useApp((s) => s.catalogs[id])
  const [opened, expand] = useTreeExpansion('schema:' + id, !!live || branch.catalogs.has(schema))
  const [busy, pending] = useState(false)
  const [error, fail] = useState('')
  const cat = live ?? branch.catalogs.get(schema)
  const matching = filter && !includes(schema, filter) ? filter : ''
  const open = !!matching || (opened ?? (auto && !!cat))
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!active || !live) return
    expand(true)
    const frame = requestAnimationFrame(() =>
      ref.current?.firstElementChild?.scrollIntoView({ block: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [active, !!live])
  const read = async (force = false) => {
    if (busy) return
    expand(true)
    pending(true)
    fail('')
    try {
      if (live && force) await refresh(id)
      else await loadBranch(source, database, schema, false, force)
    } catch (e) {
      fail(message(e))
    } finally {
      pending(false)
    }
  }
  const query = () => openTargetQuery(source, database, schema)
  const create = async () => {
    if (await connect(id, false)) openModal({ kind: 'designer', profile: id })
  }
  const menu: MenuEntry[] = [
    { text: tr('新建查询'), icon: SquareTerminal, run: query },
    objectSearchEntry(id),
    { text: tr('刷新结构'), icon: RefreshCw, run: () => read(true) },
    ...(!source.readOnly ? [{ text: tr('新建表…'), icon: Plus, run: create }] : []),
  ]
  const profile = profileBy(id)!
  return (
    <div
      className="pg-schema-node"
      data-search-profile={id}
      ref={ref}
      onKeyDown={treeRefresh(() => read(true))}
    >
      <TreeRow
        label={schema}
        stat={stat}
        active={active}
        busy={busy}
        expanded={open}
        depth="schema"
        menu={menu}
        query={query}
        toggle={() => (open ? expand(false) : void read())}
      />
      {open && (
        <div className="pg-objects">
          {error ? (
            <button className="pg-retry" title={error} onClick={() => read(true)}>
              <RefreshCw size={13} />
              {error}
            </button>
          ) : cat ? (
            cat.tables.length ? (
              render(profile, cat, matching)
            ) : (
              <EmptyObjects profile={profile} create={create} />
            )
          ) : null}
        </div>
      )}
    </div>
  )
}

// Refresh previously inspected schemas without opening the rest. An active
// transaction owns its own catalog until commit or rollback.
async function refreshDatabase(source: Profile, database: string) {
  const branch = get().sourceTrees[source.id]?.branches.get(database)
  const loaded = new Set(branch?.catalogs.keys())
  const fresh = await loadBranch(source, database, undefined, !loaded.size, true)
  for (const { name } of fresh.schemas) {
    if (!loaded.has(name) && (fresh.schemas.length !== 1 || fresh.catalogs.has(name))) continue
    const id = targetId(source, database, name)
    if (get().jobs[id] || get().tx[id]) continue
    if (get().catalogs[id]) await refresh(id, true)
    else await loadBranch(source, database, name, false, true)
  }
}

type DatabaseProps = {
  source: Profile
  database: string
  branch?: DatabaseBranch
  filter: string
  render: RenderObjects
}
function DatabaseNode({ source, database, branch, filter, render }: DatabaseProps) {
  const active = useApp(
    (s) => sourceId(s.connection) === source.id && profileBy(s.connection, s)?.database === database,
  )
  const [opened, expand] = useTreeExpansion('db:' + database, !!branch)
  const [busy, pending] = useState(false)
  const [error, fail] = useState('')
  const matching = filter && !includes(database, filter) ? filter : ''
  const open = !!matching || (opened ?? (!!branch && database === source.database))
  useEffect(() => {
    if (active && branch) expand(true)
  }, [active, !!branch])
  const read = async (force = false) => {
    if (busy) return
    expand(true)
    pending(true)
    fail('')
    try {
      if (force) await refreshDatabase(source, database)
      else await loadBranch(source, database, undefined, true)
    } catch (e) {
      fail(message(e))
    } finally {
      pending(false)
    }
  }
  const query = async () => {
    try {
      const db = await loadBranch(source, database)
      const schemas = db.schemas.map((s) => s.name)
      if (!schemas.length) throw new Error(tr('当前账号没有可访问的用户架构。'))
      if (schemas.length === 1) await openTargetQuery(source, database, schemas[0])
      else openModal({ kind: 'sibling', profile: source.id, database })
    } catch (e) {
      report(e)
    }
  }
  const menu: MenuEntry[] = [
    { text: tr('新建查询'), icon: SquareTerminal, run: query },
    objectSearchEntry(source.id, database),
    { text: tr('刷新结构'), icon: RefreshCw, run: () => read(true) },
  ]
  return (
    <div className="pg-db-node" onKeyDown={treeRefresh(() => read(true))}>
      <TreeRow
        depth="database"
        label={database}
        filterButton={
          branch &&
          (branch.schemas.length > 1 || (branch.schemas.length > 0 && branch.shown?.size === 0)) && (
            <button
              className="pg-count"
              title={tr('选择显示的架构')}
              aria-label={tr('选择显示的架构') + ' · ' + database}
              onClick={() => openModal({ kind: 'visibility', profile: source.id, database })}
            >
              {branch.shown?.size ?? branch.schemas.length} / {branch.schemas.length}
            </button>
          )
        }
        expanded={open}
        active={active}
        busy={busy}
        menu={menu}
        query={query}
        toggle={() => (open ? expand(false) : void read())}
      />
      {open &&
        (error ? (
          <button className="pg-retry" title={error} onClick={() => read(true)}>
            <RefreshCw size={13} />
            {error}
          </button>
        ) : (
          branch &&
          (!branch.schemas.length ? (
            <div className="pg-empty">{tr('当前账号没有可访问的用户架构。')}</div>
          ) : branch.shown?.size === 0 ? (
            <div className="pg-empty">
              <span>{tr('已选架构暂不可用')}</span>
              <button
                className="link"
                onClick={() => openModal({ kind: 'visibility', profile: source.id, database })}
              >
                {tr('选择显示的架构')}
              </button>
            </div>
          ) : (
            branch.schemas
              .filter(
                (s) =>
                  (!branch.shown || branch.shown.has(s.name)) &&
                  (!matching || matchesSchema(branch, s.name, matching)),
              )
              .map((stat) => (
                <SchemaNode
                  key={stat.name}
                  source={source}
                  database={database}
                  stat={stat}
                  branch={branch}
                  auto={
                    branch.schemas.length === 1 ||
                    (database === source.database && stat.name === source.schema)
                  }
                  filter={matching}
                  render={render}
                />
              ))
          ))
        ))}
    </div>
  )
}

export function DatabaseTree({
  source,
  tree,
  query,
  render,
}: {
  source: Profile
  tree: SourceTree
  query: string
  render: RenderObjects
}) {
  const [limit, more] = useState(100)
  const DatabaseItem = hasSchemas(source.engine) ? DatabaseNode : FlatDatabase
  const active = useApp((s) =>
    sourceId(s.connection) === source.id ? profileBy(s.connection, s)?.database : undefined,
  )
  const names = tree.names.filter((n) => branchMatches(tree, n, query))
  // A busy server may have thousands of databases. Keep the entry and
  // active targets in view without rendering other pages or undoing filters.
  const page = names.slice(0, limit)
  if (names.length > limit) {
    const overflow = names.slice(limit).filter((name) => name === active || name === source.database)
    page.unshift(...overflow)
  }
  return (
    <div className="pg-tree">
      {!query &&
        tree.limited &&
        (source.engine === 'redis' ? (
          <button
            className="directory-note link"
            onClick={() => openModal({ kind: 'sibling', profile: source.id })}
          >
            {tr('未列出空库？按编号打开…')}
          </button>
        ) : source.engine === 'oracle' || source.engine === 'duckdb' ? (
          <div className="directory-note">{tr('目录信息受限，仅显示已知架构。')}</div>
        ) : (
          <button
            className="directory-note link"
            onClick={() => openModal({ kind: 'sibling', profile: source.id, manual: true })}
          >
            {tr('目录信息受限，按库名打开…')}
          </button>
        ))}
      {!query && tree.shown?.size === 0 && (
        <div className="pg-empty">
          <span>{tr('已选数据库暂不可用')}</span>
          <button className="link" onClick={() => openModal({ kind: 'visibility', profile: source.id })}>
            {tr('选择显示的数据库')}
          </button>
        </div>
      )}
      {page.map((name) => (
        <DatabaseItem
          key={name}
          source={source}
          database={name}
          branch={tree.branches.get(name)}
          filter={query}
          render={render}
        />
      ))}
      {names.length > page.length && (
        <button className="link load-more" onClick={() => more(limit + 100)}>
          {tr('加载更多')}
        </button>
      )}
    </div>
  )
}

function FlatDatabase({ source, database, branch, filter, render }: DatabaseProps) {
  const id = targetId(source, database)
  const p = profileBy(id)!
  const active = useApp((s) => s.connection === id)
  const live = useApp((s) => s.catalogs[id])
  const cat = live ?? branch?.catalogs.get('')
  const [opened, expand] = useTreeExpansion('db:' + database, !!branch)
  const [busy, pending] = useState(false)
  const [error, fail] = useState('')
  const row = useRef<HTMLDivElement>(null)
  const matching = filter && !includes(database, filter) ? filter : ''
  const open = !!matching || (opened ?? (!!cat && source.database === database))
  const inspect = isNonSql(p.engine)
  useEffect(() => {
    if (!active || !live) return
    expand(true)
    const frame = requestAnimationFrame(() =>
      row.current?.firstElementChild?.scrollIntoView({ block: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [active, !!live])
  const read = async (force = false) => {
    if (busy) return
    expand(true)
    pending(true)
    fail('')
    try {
      if (live && force) await refresh(id, true)
      else await loadBranch(source, database, undefined, true, force)
    } catch (e) {
      fail(message(e))
    } finally {
      pending(false)
    }
  }
  const create = async () => {
    if (await connect(id, false)) openModal({ kind: 'designer', profile: id })
  }
  const query = () => openTargetQuery(source, database, '')
  const action = inspect ? tr('打开数据库') : tr('新建查询')
  const menu: MenuEntry[] = [
    { text: action, icon: SquareTerminal, run: query },
    ...(!inspect ? [objectSearchEntry(id, database)] : []),
    { text: tr('刷新结构'), icon: RefreshCw, run: () => read(true) },
    ...(!p.readOnly && !inspect ? [{ text: tr('新建表…'), icon: Plus, run: create }] : []),
  ]
  const tables = cat?.tables.filter((t) => t.kind === 'table').length ?? 0
  return (
    <div
      ref={row}
      data-search-profile={id}
      className="pg-db-node flat-db"
      onKeyDown={treeRefresh(() => read(true))}
    >
      <TreeRow
        depth="database"
        label={database}
        action={action}
        active={active}
        busy={busy}
        expanded={open}
        stat={cat && !inspect ? { name: database, tables, views: cat.tables.length - tables } : undefined}
        menu={menu}
        query={query}
        toggle={() => (open ? expand(false) : void read())}
      />
      {open && (
        <div className="pg-objects">
          {error ? (
            <button className="pg-retry" title={error} onClick={() => read(true)}>
              <RefreshCw size={13} />
              {error}
            </button>
          ) : cat ? (
            cat.tables.length || inspect ? (
              render(p, cat, matching)
            ) : (
              <EmptyObjects profile={p} create={create} />
            )
          ) : null}
        </div>
      )}
    </div>
  )
}
