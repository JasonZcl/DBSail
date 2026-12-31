import { columnProblem } from '../../shared/catalog/catalogTools'
import { scopeOf } from '../../shared/sql/statements'
import { DatabaseTree, branchMatches, TreeExpansion, useTreeExpansion, treeRefresh } from './DatabaseTree'
import { sourceId } from '../../shared/connections/connectionScope'
import { HistoryPanel } from '../query/HistoryPanel'
import { language, tr, columnCount } from '../../shared/i18n'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type DragEvent,
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowRightLeft,
  LayoutDashboard,
  Pin,
  PinOff,
  FolderCog,
  ListFilter,
  HardDriveDownload,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  CircleAlert,
  CircleHelp,
  Code2,
  Copy,
  Database,
  Ellipsis,
  Eye,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  GitCompareArrows,
  ListChecks,
  KeyRound,
  Braces,
  History,
  Link2,
  LoaderCircle,
  Network,
  ChartSpline,
  Pencil,
  PencilRuler,
  Plus,
  PlugZap,
  RefreshCw,
  Search,
  Settings2,
  SquareTerminal,
  Star,
  Table2,
  TableProperties,
  Trash2,
  Unplug,
  Upload,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import { pinProfile } from '../connections/ConnectionManager'
import { backupTitle, hasNativeDump } from '../../shared/data/backup'
import {
  isFileEngine,
  isNonSql,
  isSearch,
  inspectorNames,
  canSwitchDatabase,
  DEMO_ID,
  environments,
  engineNames,
  type Profile,
  type Script,
  type Table,
  type Catalog,
} from '../../shared/model'
import { recipes } from '../../shared/demo'
import { call, native } from '../api'
import { quote, tableName } from '../../shared/sql/statements'
import { Button, cx, drag, Empty, EngineIcon, IconButton } from '../primitives'
import {
  activeTab,
  catalogBy,
  ask,
  context,
  copyText,
  favKey,
  get,
  openModal,
  popup,
  prefs,
  profileBy,
  report,
  set,
  toast,
  toggleFavorite,
  useApp,
  type MenuEntry,
  type Pane,
} from '../state'
import {
  connect,
  disconnect,
  openER,
  openInspector,
  openSql,
  openStoredSql,
  openTable,
  refresh,
  selectFrom,
} from '../workbench'
import { TypeIcon } from '../grid/DataGrid'
import { insertText } from '../query/editorBridge'

export const panes: { key: Pane; name: string; icon: LucideIcon }[] = [
  {
    key: 'objects',
    get name() {
      return tr('数据库')
    },
    icon: Database,
  },
  {
    key: 'library',
    get name() {
      return tr('脚本库')
    },
    icon: FileCode2,
  },
  {
    key: 'favorites',
    get name() {
      return tr('收藏夹')
    },
    icon: Star,
  },
  {
    key: 'history',
    get name() {
      return tr('查询历史')
    },
    icon: History,
  },
]
export function changePane(key: Pane, toggle = false) {
  set((s) => ({ pane: key, hideSide: toggle && s.pane === key ? !s.hideSide : false }))
  if (key === 'history')
    void call('history')
      .then((history) => set({ history }))
      .catch(report)
  if (key === 'library')
    void call('library')
      .then((library) => set({ library }))
      .catch(report)
}
export function Rail() {
  const active = useApp((s) => (s.hideSide ? '' : s.pane))
  const tabKind = useApp((s) => activeTab(s)?.kind)
  const engine = useApp((s) => profileBy(s.connection, s)?.engine)
  const title = isNonSql(engine) ? inspectorNames[engine] : tr('数据库关系图')
  return (
    <nav className="rail" aria-label={tr('主导航')}>
      {panes.map(({ key, name, icon: Icon }) => (
        <button
          className={cx(active === key && 'active')}
          key={key}
          title={name}
          aria-label={name}
          onClick={() => changePane(key, true)}
        >
          <Icon />
        </button>
      ))}
      <i />
      <button
        title={title}
        aria-label={title}
        className={cx(tabKind === (isNonSql(engine) ? engine : 'erd') && 'active')}
        onClick={() => openER()}
      >
        {engine === 'redis' ? (
          <KeyRound />
        ) : engine === 'mongodb' ? (
          <Braces />
        ) : isSearch(engine) ? (
          <Search />
        ) : (
          <Network />
        )}
      </button>
      <button
        disabled={isNonSql(engine)}
        title={tr('跨库传输')}
        aria-label={tr('跨库传输')}
        onClick={() => openModal({ kind: 'transfer', profile: get().connection })}
      >
        <ArrowRightLeft />
      </button>
      <button
        title={tr('报表仪表板')}
        aria-label={tr('报表仪表板')}
        onClick={() => openModal({ kind: 'dashboard' })}
      >
        <LayoutDashboard />
      </button>
      <span className="grow" />
      {native && (
        <button
          title={tr('打开浏览器工作区')}
          onContextMenu={(e) => {
            e.preventDefault()
            openModal({ kind: 'webService' })
          }}
          aria-label={tr('打开浏览器工作区')}
          onClick={() => native?.action('open-web').catch(report)}
        >
          <Globe />
        </button>
      )}
      <button title={tr('使用帮助')} aria-label={tr('使用帮助')} onClick={() => openModal({ kind: 'help' })}>
        <CircleHelp />
      </button>
      <button
        title={tr('设置  Ctrl+,')}
        aria-label={tr('设置')}
        onClick={() => openModal({ kind: 'settings' })}
      >
        <Settings2 />
      </button>
    </nav>
  )
}
export function profileMenu(p: Profile): MenuEntry[] {
  const cat = get().catalogs[p.id] ?? get().sourceTrees[p.id]
  const redis = p.engine === 'redis',
    mongo = p.engine === 'mongodb'
  const sqlActions: MenuEntry[] = isNonSql(p.engine) ? [] : sqlProfileActions(p)
  return [
    {
      text: cat ? tr('断开连接') : tr('连接数据库'),
      icon: cat ? Unplug : PlugZap,
      run: () => (cat ? disconnect(p.id) : connect(p.id)),
    },
    {
      text: isNonSql(p.engine) ? tr('打开') + inspectorNames[p.engine] : tr('新建查询'),
      icon: redis
        ? KeyRound
        : mongo
          ? Braces
          : p.engine === 'prometheus'
            ? ChartSpline
            : p.engine === 'neo4j'
              ? Network
              : isSearch(p.engine)
                ? Search
                : SquareTerminal,
      run: () => openSql('', p.id),
    },
    ...(canSwitchDatabase(p.engine)
      ? [
          {
            text:
              p.engine === 'postgres'
                ? tr('选择数据库或架构')
                : p.engine === 'oracle' || p.engine === 'duckdb'
                  ? tr('打开其他架构…')
                  : tr('打开其他数据库…'),
            icon: PlugZap,
            disabled: !cat || !!get().jobs[p.id],
            run: () => openModal({ kind: 'sibling', profile: p.id }),
          },
        ]
      : []),
    ...(canSwitchDatabase(p.engine) && cat
      ? [
          {
            text: tr('会话与事务…'),
            icon: KeyRound,
            key: String(Object.keys(get().catalogs).filter((id) => sourceId(id) === p.id).length),
            run: () => openModal({ kind: 'sessions', profile: p.id }),
          },
        ]
      : []),
    ...sqlActions,
    ...profileSettings(p),
  ]
}
function sqlProfileActions(p: Profile): MenuEntry[] {
  const cat = get().catalogs[p.id]
  return [
    {
      text: tr('搜索数据库对象…'),
      icon: Search,
      disabled: !cat && !get().sourceTrees[sourceId(p.id)],
      run: () => openModal({ kind: 'objectSearch', profile: p.id }),
    },
    {
      text: tr('跨表查找数据…'),
      icon: Search,
      disabled: !cat || !!get().jobs[p.id] || !!get().tx[p.id],
      run: () => openModal({ kind: 'catalogTools', profile: p.id, tool: 'search' }),
    },
    {
      text: tr('导出数据字典…'),
      icon: BookOpen,
      disabled: !cat,
      run: () => openModal({ kind: 'catalogTools', profile: p.id, tool: 'dictionary' }),
    },
    {
      text: tr('新建表…'),
      icon: TableProperties,
      disabled: p.readOnly || !cat,
      run: () => openModal({ kind: 'designer', profile: p.id }),
    },
    { text: tr('关系图'), icon: Network, run: () => openER(p.id) },
    null,
    { text: tr('刷新结构'), icon: RefreshCw, run: () => refresh(p.id) },
    {
      text: tr('导入数据…'),
      icon: Upload,
      disabled: p.readOnly || !cat,
      run: () => openModal({ kind: 'import', profile: p.id }),
    },
    {
      text: tr('结构比对…'),
      icon: GitCompareArrows,
      run: () => openModal({ kind: 'compare', profile: p.id }),
    },
    {
      text: tr('表数据比对…'),
      icon: GitCompareArrows,
      run: () => openModal({ kind: 'match', profile: p.id }),
    },
    {
      text: tr('数据传输…'),
      icon: ArrowRightLeft,
      run: () => openModal({ kind: 'transfer', profile: p.id }),
    },
    ...(isFileEngine(p.engine) || (native && hasNativeDump(p.engine))
      ? [
          {
            text: backupTitle(p.engine) + '…',
            icon: HardDriveDownload,
            disabled: !cat && p.engine !== 'duckdb',
            run: () => openModal({ kind: 'backup', profile: p.id }),
          },
        ]
      : []),
  ]
}
function profileSettings(p: Profile): MenuEntry[] {
  return [
    ...(p.managed
      ? [
          {
            text: p.managed === 'desktop' ? tr('请在桌面端管理 SSH 连接。') : tr('由团队管理员管理'),
            disabled: true,
          },
        ]
      : !p.demo
        ? [
            null,
            {
              text: p.pinned ? tr('取消置顶') : tr('置顶连接'),
              icon: p.pinned ? PinOff : Pin,
              run: () => pinProfile(p),
            },
            {
              text: tr('整理连接分组…'),
              icon: FolderCog,
              run: () => openModal({ kind: 'manageConnections', profile: p.id }),
            },
            { text: tr('编辑连接…'), icon: Pencil, run: () => openModal({ kind: 'connection', p }) },
            {
              text: tr('复制连接…'),
              icon: Copy,
              run: () =>
                openModal({
                  kind: 'connection',
                  p: {
                    ...p,
                    pinned: false,
                    id: '',
                    name: p.name + tr(' 副本'),
                    hasPassword: false,
                    remembered: false,
                  },
                }),
            },
            { text: tr('移除连接'), icon: Trash2, danger: true, run: () => disconnect(p.id, true) },
          ]
        : []),
  ]
}
export function objectMenu(p: Profile, t: Table): MenuEntry[] {
  const scoped = async (action: () => void) => {
    if (!canSwitchDatabase(p.engine) || (await connect(p.id, false))) action()
  }
  return [
    { text: tr('打开数据'), icon: Table2, run: () => openTable(p.id, t.name) },
    { text: tr('查看结构'), icon: TableProperties, run: () => openTable(p.id, t.name, 'columns') },
    {
      text: tr('查找表引用…'),
      icon: Search,
      run: () => openModal({ kind: 'tableUsages', profile: p.id, table: t.name }),
    },
    {
      text: tr('可视化查询…'),
      icon: ListChecks,
      disabled: !!t.columnError,
      run: () => scoped(() => openModal({ kind: 'builder', profile: p.id, table: t.name })),
    },
    { text: tr('生成 SELECT'), icon: Code2, run: () => selectFrom(p.id, t.name) },
    { text: tr('查看 DDL'), icon: FileText, run: () => openTable(p.id, t.name, 'ddl') },
    { text: tr('查看关联表'), icon: Network, disabled: t.kind === 'view', run: () => openER(p.id, t.name) },
    null,
    { text: tr('复制名称'), icon: Copy, run: () => copyText(t.name) },
    {
      text: get().favorites.includes(favKey(p.id, t.name)) ? tr('取消收藏') : tr('添加到收藏夹'),
      icon: Star,
      run: () => toggleFavorite(p.id, t.name),
    },
    ...(t.kind === 'table' && !t.columnError
      ? [
          null,
          {
            text: tr('修改表结构…'),
            icon: PencilRuler,
            disabled: p.readOnly,
            run: () => scoped(() => openModal({ kind: 'designer', profile: p.id, table: t.name })),
          },
          {
            text: tr('导入数据…'),
            icon: Upload,
            disabled: p.readOnly,
            run: () => scoped(() => openModal({ kind: 'import', profile: p.id, table: t.name })),
          },
          {
            text: tr('表数据比对…'),
            icon: GitCompareArrows,
            run: () => scoped(() => openModal({ kind: 'match', profile: p.id, table: t.name })),
          },
          {
            text: tr('跨库传输…'),
            icon: ArrowRightLeft,
            run: () => scoped(() => openModal({ kind: 'transfer', profile: p.id, table: t.name })),
          },
        ]
      : []),
  ]
}
function fieldActions(profile: string, table: string, name: string) {
  const quoted = () => quote(profileBy(profile)!.engine, name)
  const insert = () => insertText(quoted())
  const definition = () => openTable(profile, table, 'columns', undefined, name)
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => e.dataTransfer.setData('text/plain', quoted()),
    onDoubleClick: insert,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.repeat || e.nativeEvent.isComposing || (e.key !== 'F12' && e.key !== 'Enter')) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'F12') void definition()
      else insert()
    },
    onContextMenu: (e: MouseEvent) =>
      context(e, [
        { text: tr('在结构中定位 · {0}', name), icon: TableProperties, key: 'F12', run: definition },
        {
          text: tr('在数据中定位 · {0}', name),
          icon: Table2,
          run: () => openTable(profile, table, 'rows', undefined, name),
        },
        null,
        { text: tr('复制字段名'), icon: Copy, run: () => copyText(name) },
        { text: tr('插入编辑器'), icon: Code2, run: insert },
      ]),
  }
}
function TreeFields({ p, t, query }: { p: Profile; t: Table; query: string }) {
  const [limit, setLimit] = useState(180)
  const fields = query ? t.columns.filter((c) => c.name.toLowerCase().includes(query)) : t.columns
  return (
    <>
      {fields.slice(0, limit).map((c) => (
        <button
          key={c.name}
          className="branch tree-field"
          title={c.name + ' · ' + c.type}
          {...fieldActions(p.id, t.name, c.name)}
        >
          <TypeIcon f={c} />
          <span className="truncate">{c.name}</span>
          <small>{c.type}</small>
        </button>
      ))}
      {fields.length > limit && (
        <button className="link load-more" onClick={() => setLimit(limit + 180)}>
          {tr('加载更多字段 · 剩余 {0}', fields.length - limit)}
        </button>
      )}
    </>
  )
}
function ObjectBranch({ t, p, query }: { t: Table; p: Profile; query: string }) {
  const [expanded, expand] = useTreeExpansion('fields:' + p.id + ':' + t.name)
  const focus = useApp((s) => s.focused?.profile === p.id && s.focused?.table === t.name)
  const favorite = useApp((s) => s.favorites.includes(favKey(p.id, t.name)))
  const Icon = t.kind === 'table' ? Table2 : Eye
  function select(e?: MouseEvent<HTMLDivElement>) {
    // Opening the preview can cover the second click on a low tree item.
    // Keep the hit target stable for the double-click, but select immediately.
    const tree = e?.detail === 1 && e.currentTarget.closest('.tree-scroll')
    const deferPreview =
      !!tree &&
      !tree.nextElementSibling?.matches('.object-detail') &&
      e.clientY >= tree.getBoundingClientRect().bottom - get().prefs.detailHeight
    set({
      focused: { profile: p.id, table: t.name, deferPreview },
      ...(canSwitchDatabase(p.engine) ? {} : { connection: p.id }),
    })
  }
  return (
    <>
      <div
        className={cx('branch tree-object', focus && 'selected')}
        title={t.columnError ? columnProblem(t) : t.comment || t.name}
        onClick={select}
        onKeyDown={(e) => {
          if (e.key !== 'F12' && !(e.altKey && e.key === 'F7')) return
          e.preventDefault()
          if (e.repeat || e.nativeEvent.isComposing) return
          if (e.key === 'F12') void openTable(p.id, t.name, 'columns')
          else openModal({ kind: 'tableUsages', profile: p.id, table: t.name })
        }}
        onDoubleClick={() => openTable(p.id, t.name)}
        onContextMenu={(e) => {
          select()
          context(e, objectMenu(p, t))
        }}
      >
        <button
          aria-label={t.columnError ? tr('查看 DDL') : expanded ? tr('折叠字段') : tr('展开字段')}
          className="twisty"
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={() => (t.columnError ? void openTable(p.id, t.name, 'ddl') : expand(!expanded))}
        >
          {t.columnError ? (
            <CircleAlert className="danger-text" aria-label={tr('字段不可用')} />
          ) : expanded ? (
            <ChevronDown />
          ) : (
            <ChevronRight />
          )}
        </button>
        <Icon size={15} className={t.kind === 'table' ? 'table-icon' : 'view-icon'} />
        <button
          draggable="true"
          onDragStart={(e) => e.dataTransfer.setData('text/plain', tableName(p.engine, t.name, scopeOf(t)))}
          className="tree-title"
          onKeyDown={(e) => {
            if (e.key === 'Enter') void openTable(p.id, t.name)
          }}
        >
          {t.name}
        </button>
        {t.materialized && (
          <small className="materialized-kind" title={tr('物化视图')}>
            {tr('物化')}
          </small>
        )}
        {favorite && <Star size={12} className="gold" fill="currentColor" />}
        <button
          title={tr('更多操作 · ') + t.name}
          className="hover-more"
          onClick={(e) => {
            select()
            popup(e.currentTarget, objectMenu(p, t))
          }}
        >
          <Ellipsis size={15} />
        </button>
      </div>
      {(expanded || (query && !t.name.toLowerCase().includes(query))) && (
        <TreeFields key={query} p={p} t={t} query={t.name.toLowerCase().includes(query) ? '' : query} />
      )}
    </>
  )
}
function ObjectGroups({ p, cat, query }: { p: Profile; cat: Catalog; query: string }) {
  const groups = {
    table: useTreeExpansion('table:' + p.id),
    view: useTreeExpansion('view:' + p.id),
  }
  const [max, showMax] = useState(180)
  const firstGroup =
    canSwitchDatabase(p.engine) && !cat.tables.some((t) => t.kind === 'table') ? 'view' : 'table'
  const matches = matchingObjects(cat, query)
  return (
    <>
      {' '}
      {(['table', 'view'] as const).map((kind) => {
        const objects = matches.filter((t) => t.kind === kind)
        const [opened, expand] = groups[kind]
        const open = opened ?? kind === firstGroup
        const visible = open || !!query
        if (query && !objects.length) return null
        return (
          <div key={kind}>
            <div className="branch group-name" onClick={() => expand(!open)}>
              <span className="twisty">{visible ? <ChevronDown /> : <ChevronRight />}</span>
              {visible ? <FolderOpen size={16} /> : <Folder size={16} />}
              <button className="tree-title">
                {kind === 'table'
                  ? tr(language() === 'en' ? '表列表' : '表')
                  : tr(language() === 'en' ? '视图列表' : '视图')}
              </button>
              <small>{objects.length}</small>
              {kind === 'table' && !p.readOnly && (
                <button
                  className="hover-more"
                  title={tr('新建表')}
                  onClick={async (e) => {
                    e.stopPropagation()
                    if (canSwitchDatabase(p.engine) && !(await connect(p.id, false))) return
                    openModal({ kind: 'designer', profile: p.id })
                  }}
                >
                  <Plus size={14} />
                </button>
              )}
            </div>
            {visible &&
              objects.slice(0, max).map((t) => <ObjectBranch key={t.name} t={t} p={p} query={query} />)}
            {visible && objects.length > max && (
              <button className="link load-more" onClick={() => showMax(max + 180)}>
                {tr('加载更多')}
              </button>
            )}
            {visible && !objects.length && (
              <div className="small-empty">{kind === 'table' ? tr('暂无表') : tr('暂无视图')}</div>
            )}
          </div>
        )
      })}{' '}
    </>
  )
}
function matchingObjects(cat: Catalog | undefined, query: string) {
  const matches =
    cat?.tables.filter(
      (t) =>
        !query ||
        t.name.toLowerCase().includes(query) ||
        t.columns.some((c) => c.name.toLowerCase().includes(query)),
    ) ?? []
  return matches
}
function InspectorBranch({ p, cat }: { p: Profile; cat: Catalog }) {
  if (!isNonSql(p.engine)) return null
  return (
    <div
      className="branch group-name"
      onClick={async () => {
        if (await connect(p.id, false)) openInspector(p.id)
      }}
    >
      <span className="twisty" />
      {p.engine === 'redis' ? (
        <KeyRound size={15} />
      ) : p.engine === 'neo4j' ? (
        <Network size={15} />
      ) : p.engine === 'prometheus' ? (
        <ChartSpline size={15} />
      ) : isSearch(p.engine) ? (
        <Search size={15} />
      ) : (
        <Braces size={15} />
      )}
      <button className="tree-title">{inspectorNames[p.engine]}</button>
      <small>
        {p.engine === 'redis'
          ? 'DB ' + p.database
          : p.engine === 'prometheus'
            ? cat.metrics?.names.length === 1 && !cat.metrics.limited
              ? tr('1 个指标')
              : tr('{0} 个指标', String(cat.metrics?.names.length ?? 0) + (cat.metrics?.limited ? '+' : ''))
            : p.engine === 'neo4j'
              ? (cat.graph?.labels.length ?? 0) + tr(' 个标签')
              : isSearch(p.engine)
                ? (cat.indices?.length ?? 0) + tr(' 个索引')
                : (cat.collections?.length ?? 0) + tr(' 个对象')}
      </small>
    </div>
  )
}
function SchemaTree({ p, query, fold }: { p: Profile; query: string; fold: number }) {
  const cat = useApp((s) => s.catalogs[p.id]),
    pending = useApp((s) => s.jobs[p.id]?.action === tr('连接中'))
  const active = useApp((s) => sourceId(s.connection) === p.id)
  const tree = useApp((s) => s.sourceTrees[p.id])
  const transactions = useApp((s) =>
    canSwitchDatabase(p.engine)
      ? Object.keys(s.tx).filter((key) => s.tx[key] && sourceId(key) === p.id).length
      : 0,
  )
  const header = useRef<HTMLDivElement>(null)
  const connected = !!cat || !!tree
  const [expanded, expand] = useState(connected || p.demo)
  const [expansions] = useState(() => new Map<string, boolean>())
  useEffect(() => {
    if (!connected) expansions.clear()
  }, [connected, expansions])
  useEffect(() => {
    if (fold) {
      expansions.clear()
      expand(false)
    }
  }, [fold])
  useEffect(() => {
    if (connected && active) expand(true)
  }, [connected, active])
  useEffect(() => {
    if (!active || !connected || !canSwitchDatabase(p.engine)) return
    // A newly connected database can be below hundreds of objects from another one.
    const frame = requestAnimationFrame(() =>
      header.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [connected, active, p.engine])
  const matches = tree ? [] : matchingObjects(cat, query)
  if (
    query &&
    !matches.length &&
    !tree?.names.some((name) => branchMatches(tree, name, query)) &&
    !cat?.metrics?.names.some((x) => x.toLowerCase().includes(query)) &&
    !cat?.indices?.some((x) => x.toLowerCase().includes(query)) &&
    !cat?.graph?.labels
      .concat(cat.graph.types, cat.graph.properties)
      .some((x) => x.toLowerCase().includes(query)) &&
    !cat?.collections?.some((c) => c.name.toLowerCase().includes(query)) &&
    !p.name.toLowerCase().includes(query)
  )
    return null
  const toggle = async () => {
    if (!active) set({ connection: p.id })
    if (!connected) {
      if (await connect(p.id)) {
        expand(true)
        if (isNonSql(p.engine)) openInspector(p.id)
      }
    } else expand(!expanded)
  }
  return (
    <div className="tree-group" data-source={p.id} onKeyDown={treeRefresh(() => connected && refresh(p.id))}>
      <div
        ref={header}
        className={cx('branch connection-node', active && 'current')}
        onClick={toggle}
        title={engineNames[p.engine] + ' · ' + (p.demo ? tr('内置示例') : p.database)}
        onContextMenu={(e) => context(e, profileMenu(p))}
      >
        <span className="twisty">
          {pending ? (
            <LoaderCircle className="spin" />
          ) : connected && (expanded || query) ? (
            <ChevronDown />
          ) : (
            <ChevronRight />
          )}
        </span>
        <span className="connection-mark">
          <EngineIcon engine={p.engine} size={18} />
          <i className={cx('dot', connected && 'online')} />
        </span>
        <button className="tree-title">{p.name}</button>
        {transactions > 0 && (
          <button
            className="pg-tx-count"
            title={tr('查看未提交事务')}
            aria-label={tr('查看未提交事务')}
            onClick={(e) => {
              e.stopPropagation()
              openModal({ kind: 'sessions', profile: p.id })
            }}
          >
            <KeyRound size={12} />
            {transactions}
          </button>
        )}
        {tree && (
          <button
            className="pg-count"
            title={tr('选择显示的数据库')}
            aria-label={tr('选择显示的数据库')}
            onClick={(e) => {
              e.stopPropagation()
              openModal({ kind: 'visibility', profile: p.id })
            }}
          >
            {tree.shown?.size ?? tree.names.length} / {tree.names.length}
          </button>
        )}
        {p.pinned && <Pin size={12} className="accent" />}
        <span className={cx('env', p.env)}>{p.demo ? tr('示例') : environments[p.env]}</span>
        <button
          className="hover-more"
          title={tr('管理连接 · ') + p.name}
          onClick={(e) => {
            e.stopPropagation()
            popup(e.currentTarget, profileMenu(p))
          }}
        >
          <Ellipsis size={16} />
        </button>
      </div>
      {connected && (expanded || query) && (
        <TreeExpansion.Provider value={expansions}>
          <div className="schema-tree">
            {tree ? (
              <DatabaseTree
                source={p}
                tree={tree}
                query={query}
                render={(target, c, q) =>
                  isNonSql(target.engine) ? (
                    <InspectorBranch p={target} cat={c} />
                  ) : (
                    <ObjectGroups p={target} cat={c} query={q} />
                  )
                }
              />
            ) : isNonSql(p.engine) ? (
              <InspectorBranch p={p} cat={cat} />
            ) : (
              <ObjectGroups p={p} cat={cat} query={query} />
            )}
          </div>
        </TreeExpansion.Provider>
      )}
    </div>
  )
}
function DetailFields({ profile, table }: { profile: string; table: Table }) {
  const scroll = useRef<HTMLDivElement>(null)
  const rowHeight = useApp((s) => (s.prefs.density === 'compact' ? 22 : 26))
  const references = useMemo(() => new Map(table.refs.map((fk) => [fk.column, fk])), [table.refs])
  const list = useVirtualizer({
    count: table.columns.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight,
    overscan: 5,
  })
  useEffect(() => {
    list.measure()
  }, [list, rowHeight])
  return (
    <div className="detail-content" ref={scroll}>
      <div className="detail-fields" style={{ height: list.getTotalSize() }}>
        {list.getVirtualItems().map(({ index, start, size }) => {
          const c = table.columns[index]
          const fk = references.get(c.name)
          return (
            <button
              key={c.name}
              style={{ top: start, height: size }}
              {...fieldActions(profile, table.name, c.name)}
              title={[
                c.name,
                c.type,
                c.comment,
                fk ? '→ ' + fk.table + '.' + fk.target : '',
                tr('双击插入字段，右键复制'),
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              {fk ? <Link2 size={13} className="accent" /> : <TypeIcon f={c} size={13} />}
              <span className="truncate">{c.name}</span>
              <small>{c.type.toLowerCase()}</small>
            </button>
          )
        })}
      </div>
    </div>
  )
}
function Detail() {
  const focus = useApp((s) => s.focused),
    height = useApp((s) => s.prefs.detailHeight)
  const table = useApp((s) =>
    focus ? catalogBy(focus.profile, s)?.tables.find((t) => t.name === focus.table) : undefined,
  )
  const [fold, collapse] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const [revealed, reveal] = useState<typeof focus>()
  const pending = focus?.deferPreview && focus !== revealed
  useEffect(() => {
    if (!pending) return
    const timer = window.setTimeout(() => reveal(focus), 500)
    return () => window.clearTimeout(timer)
  }, [pending, focus])
  const visible = !!table && !!focus && !pending
  useLayoutEffect(() => {
    if (visible)
      ref.current?.previousElementSibling
        ?.querySelector('.tree-object.selected')
        ?.scrollIntoView({ block: 'nearest' })
  }, [visible])
  if (!visible) return null
  return (
    <div
      ref={ref}
      className={cx('object-detail', fold && 'collapsed')}
      style={{ height: fold ? 36 : height }}
    >
      <div
        className="detail-divider"
        onPointerDown={(e) => {
          let value = height
          drag(
            e,
            (_, y) => {
              value = Math.max(95, Math.min(430, height - y))
              if (ref.current) ref.current.style.height = value + 'px'
            },
            () => prefs({ detailHeight: value }),
            'row-resize',
          )
        }}
      />
      <div className="detail-head" onClick={() => collapse(!fold)}>
        {fold ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        <span className="truncate">{table.name}</span>
        <small>{table.columnError ? tr('字段不可用') : columnCount(table.columns.length)}</small>
        <span className="grow" />
        <IconButton
          title={tr('查看表结构')}
          small
          size={14}
          icon={TableProperties}
          onClick={(e) => {
            e.stopPropagation()
            void openTable(focus.profile, table.name, 'columns')
          }}
        />
      </div>
      {!fold &&
        (table.columnError ? (
          <div className="detail-content">
            <p className="pane-tip" title={columnProblem(table)}>
              {columnProblem(table)}
            </p>
            <button className="link" onClick={() => openTable(focus.profile, table.name, 'ddl')}>
              <Code2 size={14} />
              {tr('查看 DDL')}
            </button>
          </div>
        ) : (
          <DetailFields
            key={JSON.stringify([focus.profile, table.name])}
            profile={focus.profile}
            table={table}
          />
        ))}
    </div>
  )
}
export function scriptClick(s: Script) {
  return openStoredSql(s.sql, s.profileId, s.name.replace(/\.sql$/i, '') + '.sql', s)
}
async function deleteScript(s: Script) {
  if (
    !(await ask({
      title: tr('删除此脚本？'),
      description: s.name + (s.shared ? tr(' 将从团队脚本库中移除。') : ''),
      accept: tr('删除'),
      danger: true,
    }))
  )
    return
  await call('deleteScript', { id: s.id, shared: s.shared })
  set({ library: await call('library') })
  toast(tr('脚本已删除'))
}
function LibraryPanel({ q }: { q: string }) {
  const scripts = useApp((s) => s.library)
  return (
    <div className="pane-list">
      {[false, true].map((shared) => {
        const group = scripts.filter(
          (s) => s.shared === shared && (s.name + ' ' + s.sql).toLowerCase().includes(q),
        )
        return (
          <div key={String(shared)}>
            <h4>
              {shared ? <Users size={14} /> : <Folder size={14} />}
              {shared ? tr('共享脚本') : tr('个人脚本')} <span>{group.length}</span>
            </h4>
            {group.map((s) => (
              <div key={s.id} className="branch script-item" title={s.sql} onClick={() => scriptClick(s)}>
                <FileCode2 size={15} />
                <button className="tree-title">{s.name}</button>
                {shared && <small>{s.owner}</small>}
                <button
                  className="hover-more"
                  title={tr('管理脚本')}
                  onClick={(e) => {
                    e.stopPropagation()
                    popup(e.currentTarget, [
                      { text: tr('打开脚本'), icon: FileCode2, run: () => scriptClick(s) },
                      { text: tr('复制内容'), icon: Copy, run: () => copyText(s.sql) },
                      {
                        text: tr('删除脚本'),
                        icon: Trash2,
                        disabled: s.owner !== get().info?.user,
                        danger: true,
                        run: () => deleteScript(s),
                      },
                    ])
                  }}
                >
                  <Ellipsis size={15} />
                </button>
              </div>
            ))}
            {!group.length && (
              <p className="pane-tip">
                {q ? tr('没有匹配的脚本') : shared ? tr('保存脚本时可选择共享') : tr('Ctrl + S 保存常用 SQL')}
              </p>
            )}
          </div>
        )
      })}
      <h4>
        <BookOpen size={14} />
        {tr('示例查询')}
      </h4>
      {recipes
        .filter((r) => r.name.includes(q) || r.sql.toLowerCase().includes(q))
        .map((r) => (
          <button
            key={r.name}
            className="branch recipe"
            onClick={() => openSql(r.sql, DEMO_ID, r.name + '.sql')}
          >
            <FileCode2 size={15} />
            {r.name}
          </button>
        ))}
    </div>
  )
}
function FavoritesPanel({ q }: { q: string }) {
  const stars = useApp((s) => s.favorites),
    list = stars
      .map((k) => JSON.parse(k) as [string, string])
      .filter(([id, name]) => profileBy(id) && name.toLowerCase().includes(q))
  return (
    <div className="pane-list">
      {list.length ? (
        list.map(([id, name]) => (
          <div className="favorite" key={favKey(id, name)}>
            <button onClick={() => openTable(id, name)}>
              <Table2 size={15} />
              <span className="truncate">
                {name}
                <small>{profileBy(id)?.name}</small>
              </span>
            </button>
            <IconButton
              title={tr('取消收藏')}
              icon={Star}
              size={15}
              className="filled"
              onClick={() => toggleFavorite(id, name)}
            />
          </div>
        ))
      ) : (
        <Empty icon={Star} title={tr('暂无收藏')} description={tr('右键点击表或视图，即可添加到收藏夹。')} />
      )}
    </div>
  )
}
function ConnectionTree({ profiles, query, fold }: { profiles: Profile[]; query: string; fold: number }) {
  const [closed, toggle] = useState<string[]>([])
  const active = useApp((s) => s.connection)
  const current = profiles.find((x) => x.id === sourceId(active))?.group
  useEffect(() => {
    if (current) toggle((list) => list.filter((x) => x !== current))
  }, [current, active])
  const folders = new Map<string, Profile[]>()
  for (const p of profiles) {
    const group = p.group || ''
    if (!folders.has(group)) folders.set(group, [])
    folders.get(group)!.push(p)
  }
  const names = Array.from(folders.keys()).sort((a, b) => a.localeCompare(b, 'zh-CN'))
  return (
    <>
      {names.map((name) => {
        const items = folders.get(name)!.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
        const rows = items.map((p) => {
          const match = [
            p.name,
            p.group,
            p.host,
            p.database,
            engineNames[p.engine],
            p.schema,
            environments[p.env],
          ].some((s) => s?.toLowerCase().includes(query))
          return <SchemaTree p={p} key={p.id} query={match ? '' : query} fold={fold} />
        })
        if (!name) return rows
        const open = !!query || !closed.includes(name)
        return (
          <div key={name} className={cx('profile-folder', !!query && 'filtering')}>
            <button
              className="folder-toggle"
              aria-expanded={open}
              onClick={() => toggle(open ? [...closed, name] : closed.filter((x) => x !== name))}
            >
              {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {open ? <FolderOpen size={15} /> : <Folder size={15} />}
              <span className="truncate">{name}</span>
              <small>{items.length}</small>
            </button>
            {open && rows}
          </div>
        )
      })}
    </>
  )
}
export function Navigator() {
  const viewer = useApp((s) => s.info?.membership?.role === 'viewer')
  const pane = useApp((s) => s.pane),
    width = useApp((s) => s.prefs.width),
    profiles = useApp((s) => s.profiles)
  const [search, setSearch] = useState(''),
    [fold, foldAll] = useState(0)
  const catalogs = useApp((s) => s.catalogs)
  const sourceTrees = useApp((s) => s.sourceTrees)
  const [status, filter] = useState('all')
  const choices: Record<string, string> = {
    all: tr('全部连接'),
    online: tr('仅已连接'),
    pinned: tr('仅置顶'),
    ...environments,
  }
  const shown = profiles.filter(
    (p) =>
      status === 'all' ||
      (status === 'online'
        ? !!catalogs[p.id] || !!sourceTrees[p.id]
        : status === 'pinned'
          ? !!p.pinned
          : p.env === status),
  )
  const ref = useRef<HTMLElement>(null)
  const prevIds = useRef(profiles.map((p) => p.id))
  useEffect(() => {
    if (profiles.some((p) => !prevIds.current.includes(p.id))) {
      filter('all')
      setSearch('')
    }
    prevIds.current = profiles.map((p) => p.id)
  }, [profiles])
  useEffect(() => setSearch(''), [pane])
  const activeId = useApp((s) => s.connection)
  const activeEngine = profileBy(activeId)?.engine
  const canSearch =
    activeEngine && !isNonSql(activeEngine) && (catalogs[activeId] || sourceTrees[sourceId(activeId)])
  const searchObjects = () => openModal({ kind: 'objectSearch', profile: activeId, initial: search.trim() })
  const objects = pane === 'objects',
    q = search.trim().toLowerCase()
  const clear = async () => {
    if (
      await ask({
        title: tr('清空查询历史？'),
        description: tr('将移除当前工作区的所有执行记录。已保存的脚本不会受影响。'),
        danger: true,
        accept: tr('清空'),
      })
    ) {
      await call('clearHistory')
      set({ history: [] })
    }
  }
  return (
    <aside className="sidebar" style={{ width }} ref={ref}>
      <header>
        <strong>{panes.find((p) => p.key === pane)?.name}</strong>
        <span className="grow" />
        {objects ? (
          <>
            <IconButton
              small
              icon={ChevronsDownUp}
              title={tr('全部折叠')}
              onClick={() => foldAll((n) => n + 1)}
            />
            <IconButton small icon={RefreshCw} title={tr('刷新当前连接')} onClick={() => refresh()} />
            <Button
              small
              icon={Plus}
              tone="primary"
              title={tr('新建连接')}
              disabled={viewer}
              size={17}
              onClick={() => openModal({ kind: 'connection' })}
            />
          </>
        ) : (
          <>
            <IconButton small icon={RefreshCw} title={tr('刷新')} onClick={() => changePane(pane)} />
            {pane === 'library' && (
              <IconButton small icon={FilePlus2} title={tr('新建脚本')} onClick={() => openSql()} />
            )}
            {pane === 'history' && (
              <IconButton
                small
                icon={Trash2}
                title={tr('清空历史')}
                onClick={() => void clear().catch(report)}
              />
            )}
          </>
        )}
      </header>
      <div className="side-search input-icon">
        <Search size={14} />
        <input
          placeholder={objects ? tr('搜索连接、表或字段…') : tr('搜索…')}
          aria-label={tr('搜索导航项')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && objects && q && canSearch) searchObjects()
          }}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {search && (
          <button onClick={() => setSearch('')}>
            <X size={13} />
          </button>
        )}
        {objects && (
          <button
            aria-label={tr('筛选连接')}
            title={tr('筛选连接')}
            className={cx('profile-filter', status !== 'all' && 'active')}
            onClick={(e) =>
              popup(
                e.currentTarget,
                [
                  ...Object.entries(choices).map(([key, text]) => ({
                    text,
                    checked: status === key,
                    run: () => filter(key),
                  })),
                  null,
                  {
                    text: tr('管理连接…'),
                    icon: FolderCog,
                    run: () => openModal({ kind: 'manageConnections' }),
                  },
                ],
                'right',
              )
            }
          >
            <ListFilter size={15} />
          </button>
        )}
      </div>
      {objects ? (
        <>
          {q && canSearch && (
            <button
              className="profile-scope search-more"
              title={tr('搜索数据库对象…')}
              onClick={searchObjects}
            >
              <Search size={13} />
              {tr('搜索数据库对象…')} <kbd>↵</kbd>
            </button>
          )}
          {status !== 'all' && (
            <button className="profile-scope" title={tr('清除连接筛选')} onClick={() => filter('all')}>
              {choices[status]} · {shown.length}
              <X size={12} />
            </button>
          )}
          <div className="tree-scroll">
            <ConnectionTree profiles={shown} query={q} fold={fold} />
            {(q || status !== 'all') && <div className="tree-empty">{tr('没有匹配的对象')}</div>}
            <button
              disabled={viewer}
              className="add-profile"
              onClick={() => openModal({ kind: 'connection' })}
            >
              <Plus size={15} />
              {tr('添加连接')}
            </button>
          </div>
          <Detail />
        </>
      ) : pane === 'history' ? (
        <HistoryPanel q={q} />
      ) : pane === 'favorites' ? (
        <FavoritesPanel q={q} />
      ) : (
        <LibraryPanel q={q} />
      )}
      <i
        className="side-resize"
        onDoubleClick={() => prefs({ width: 256 })}
        onPointerDown={(e) => {
          let next = width
          drag(
            e,
            (x) => {
              next = Math.max(190, Math.min(460, innerWidth * 0.38, width + x))
              if (ref.current) ref.current.style.width = next + 'px'
            },
            () => prefs({ width: next }),
          )
        }}
      />
    </aside>
  )
}
