import { useEffect, useRef, useState } from 'react'
import {
  ArrowRightLeft,
  HardDriveDownload,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  CircleHelp,
  Clock3,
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
import { backupTitle, hasNativeDump } from '../shared/backup'
import {
  isFileEngine,
  isNonSql,
  DEMO_ID,
  environments,
  engineNames,
  type Profile,
  type Script,
  type Table,
} from '../shared/model'
import { recipes } from '../shared/demo'
import { call, native, prettyMs } from './api'
import { quote, tableName } from '../shared/sql'
import { Button, cx, drag, Empty, EngineIcon, IconButton } from './primitives'
import {
  activeTab,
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
} from './state'
import {
  connect,
  disconnect,
  openER,
  openInspector,
  openSql,
  openTable,
  refresh,
  selectFrom,
} from './workbench'
import { TypeIcon } from './DataGrid'
import { insertText } from './editorBridge'

export const panes: { key: Pane; name: string; icon: LucideIcon }[] = [
  { key: 'objects', name: '数据库', icon: Database },
  { key: 'library', name: '脚本库', icon: FileCode2 },
  { key: 'favorites', name: '收藏夹', icon: Star },
  { key: 'history', name: '查询历史', icon: History },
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
  const engine = useApp((s) => s.profiles.find((p) => p.id === s.connection)?.engine)
  const title = engine === 'redis' ? '键浏览器' : engine === 'mongodb' ? '文档浏览器' : '数据库关系图'
  return (
    <nav className="rail" aria-label="主导航">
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
        {engine === 'redis' ? <KeyRound /> : engine === 'mongodb' ? <Braces /> : <Network />}
      </button>
      <button
        disabled={isNonSql(engine)}
        title="跨库传输"
        aria-label="跨库传输"
        onClick={() => openModal({ kind: 'transfer', profile: get().connection })}
      >
        <ArrowRightLeft />
      </button>
      <span className="grow" />
      {native && (
        <button
          title="打开独立浏览器工作区"
          aria-label="打开浏览器工作区"
          onClick={() => native?.action('open-web').catch(report)}
        >
          <Globe />
        </button>
      )}
      <button title="使用帮助" aria-label="使用帮助" onClick={() => openModal({ kind: 'help' })}>
        <CircleHelp />
      </button>
      <button title="设置  Ctrl+," aria-label="设置" onClick={() => openModal({ kind: 'settings' })}>
        <Settings2 />
      </button>
    </nav>
  )
}
export function profileMenu(p: Profile): MenuEntry[] {
  const cat = get().catalogs[p.id]
  const redis = p.engine === 'redis',
    mongo = p.engine === 'mongodb'
  const sqlActions: MenuEntry[] = isNonSql(p.engine) ? [] : sqlProfileActions(p)
  return [
    {
      text: cat ? '断开连接' : '连接数据库',
      icon: cat ? Unplug : PlugZap,
      run: () => (cat ? disconnect(p.id) : connect(p.id)),
    },
    {
      text: redis ? '打开键浏览器' : mongo ? '打开文档浏览器' : '新建查询',
      icon: redis ? KeyRound : mongo ? Braces : SquareTerminal,
      run: () => openSql('', p.id),
    },
    ...(!isFileEngine(p.engine)
      ? [
          {
            text: p.engine === 'oracle' ? '打开其他架构…' : '打开其他数据库…',
            icon: PlugZap,
            disabled: !cat || !!get().jobs[p.id],
            run: () => openModal({ kind: 'sibling', profile: p.id }),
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
      text: '新建表…',
      icon: TableProperties,
      disabled: p.readOnly || !cat,
      run: () => openModal({ kind: 'designer', profile: p.id }),
    },
    { text: '关系图', icon: Network, run: () => openER(p.id) },
    null,
    { text: '刷新结构', icon: RefreshCw, run: () => refresh(p.id) },
    {
      text: '导入数据…',
      icon: Upload,
      disabled: p.readOnly || !cat,
      run: () => openModal({ kind: 'import', profile: p.id }),
    },
    { text: '结构比对…', icon: GitCompareArrows, run: () => openModal({ kind: 'compare', profile: p.id }) },
    { text: '表数据比对…', icon: GitCompareArrows, run: () => openModal({ kind: 'match', profile: p.id }) },
    { text: '数据传输…', icon: ArrowRightLeft, run: () => openModal({ kind: 'transfer', profile: p.id }) },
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
    ...(!p.demo
      ? [
          null,
          { text: '编辑连接…', icon: Pencil, run: () => openModal({ kind: 'connection', p }) },
          {
            text: '复制连接…',
            icon: Copy,
            run: () =>
              openModal({
                kind: 'connection',
                p: { ...p, id: '', name: p.name + ' 副本', hasPassword: false, remembered: false },
              }),
          },
          { text: '移除连接', icon: Trash2, danger: true, run: () => disconnect(p.id, true) },
        ]
      : []),
  ]
}
export function objectMenu(p: Profile, t: Table): MenuEntry[] {
  return [
    { text: '打开数据', icon: Table2, run: () => openTable(p.id, t.name) },
    { text: '查看结构', icon: TableProperties, run: () => openTable(p.id, t.name, 'columns') },
    {
      text: '可视化查询…',
      icon: ListChecks,
      run: () => openModal({ kind: 'builder', profile: p.id, table: t.name }),
    },
    { text: '生成 SELECT', icon: Code2, run: () => selectFrom(p.id, t.name) },
    { text: '查看 DDL', icon: FileText, run: () => openTable(p.id, t.name, 'ddl') },
    { text: '查看关联表', icon: Network, disabled: t.kind === 'view', run: () => openER(p.id, t.name) },
    null,
    { text: '复制名称', icon: Copy, run: () => copyText(t.name) },
    {
      text: get().favorites.includes(favKey(p.id, t.name)) ? '取消收藏' : '添加到收藏夹',
      icon: Star,
      run: () => toggleFavorite(p.id, t.name),
    },
    ...(t.kind === 'table'
      ? [
          null,
          {
            text: '修改表结构…',
            icon: PencilRuler,
            disabled: p.readOnly,
            run: () => openModal({ kind: 'designer', profile: p.id, table: t.name }),
          },
          {
            text: '导入数据…',
            icon: Upload,
            disabled: p.readOnly,
            run: () => openModal({ kind: 'import', profile: p.id, table: t.name }),
          },
          {
            text: '表数据比对…',
            icon: GitCompareArrows,
            run: () => openModal({ kind: 'match', profile: p.id, table: t.name }),
          },
          {
            text: '跨库传输…',
            icon: ArrowRightLeft,
            run: () => openModal({ kind: 'transfer', profile: p.id, table: t.name }),
          },
        ]
      : []),
  ]
}
function ObjectBranch({ t, p, query }: { t: Table; p: Profile; query: string }) {
  const [expanded, expand] = useState(false)
  const focus = useApp((s) => s.focused?.profile === p.id && s.focused?.table === t.name)
  const favorite = useApp((s) => s.favorites.includes(favKey(p.id, t.name)))
  const Icon = t.kind === 'table' ? Table2 : Eye
  function select() {
    set({ focused: { profile: p.id, table: t.name }, connection: p.id })
  }
  return (
    <>
      <div
        className={cx('branch tree-object', focus && 'selected')}
        title={t.comment || t.name}
        onClick={select}
        onDoubleClick={() => openTable(p.id, t.name)}
        onContextMenu={(e) => {
          select()
          context(e, objectMenu(p, t))
        }}
      >
        <button
          aria-label={expanded ? '折叠字段' : '展开字段'}
          className="twisty"
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={() => expand(!expanded)}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </button>
        <Icon size={15} className={t.kind === 'table' ? 'table-icon' : 'view-icon'} />
        <button
          draggable="true"
          onDragStart={(e) => e.dataTransfer.setData('text/plain', tableName(p.engine, t.name, p.schema))}
          className="tree-title"
          onKeyDown={(e) => {
            if (e.key === 'Enter') void openTable(p.id, t.name)
          }}
        >
          {t.name}
        </button>
        {favorite && <Star size={12} className="gold" fill="currentColor" />}
        <button
          title={'更多操作 · ' + t.name}
          className="hover-more"
          onClick={(e) => {
            select()
            popup(e.currentTarget, objectMenu(p, t))
          }}
        >
          <Ellipsis size={15} />
        </button>
      </div>
      {(expanded || (query && !t.name.toLowerCase().includes(query))) &&
        t.columns
          .filter((c) => !query || c.name.toLowerCase().includes(query) || expanded)
          .map((c) => (
            <div
              key={c.name}
              className="branch tree-field"
              title={c.name + ' · ' + c.type}
              onDoubleClick={() => insertText(quote(p.engine, c.name))}
            >
              <TypeIcon f={c} />
              <span className="truncate">{c.name}</span>
              <small>{c.type}</small>
            </div>
          ))}
    </>
  )
}
function SchemaTree({
  p,
  query,
  fold,
  openTick,
}: {
  p: Profile
  query: string
  fold: number
  openTick: number
}) {
  const cat = useApp((s) => s.catalogs[p.id]),
    pending = useApp((s) => s.jobs[p.id]?.action === '连接中')
  const active = useApp((s) => s.connection === p.id)
  const [expanded, expand] = useState(!!cat || p.demo),
    [group, groupSet] = useState({ table: true, view: false })
  const [max, showMax] = useState(180)
  useEffect(() => {
    if (fold) expand(false)
  }, [fold])
  useEffect(() => {
    if (cat && active) expand(true)
  }, [cat, active, openTick])
  const matches =
    cat?.tables.filter(
      (t) =>
        !query ||
        t.name.toLowerCase().includes(query) ||
        t.columns.some((c) => c.name.toLowerCase().includes(query)),
    ) ?? []
  if (
    query &&
    !matches.length &&
    !cat?.collections?.some((c) => c.name.toLowerCase().includes(query)) &&
    !p.name.toLowerCase().includes(query)
  )
    return null
  const toggle = async () => {
    set({ connection: p.id })
    if (!cat) {
      if (await connect(p.id)) {
        expand(true)
        if (isNonSql(p.engine)) openInspector(p.id)
      }
    } else expand(!expanded)
  }
  return (
    <div className="tree-group">
      <div
        className={cx('branch connection-node', active && 'current')}
        onClick={toggle}
        title={engineNames[p.engine] + ' · ' + (p.demo ? '内置示例' : p.database)}
        onContextMenu={(e) => context(e, profileMenu(p))}
      >
        <span className="twisty">
          {pending ? (
            <LoaderCircle className="spin" />
          ) : cat && (expanded || query) ? (
            <ChevronDown />
          ) : (
            <ChevronRight />
          )}
        </span>
        <span className="connection-mark">
          <EngineIcon engine={p.engine} size={18} />
          <i className={cx('dot', !!cat && 'online')} />
        </span>
        <button className="tree-title">{p.name}</button>
        <span className={cx('env', p.env)}>{p.demo ? '示例' : environments[p.env]}</span>
        <button
          className="hover-more"
          title={'管理连接 · ' + p.name}
          onClick={(e) => {
            e.stopPropagation()
            popup(e.currentTarget, profileMenu(p))
          }}
        >
          <Ellipsis size={16} />
        </button>
      </div>
      {cat && (expanded || query) && (
        <div className="schema-tree">
          {isNonSql(p.engine) ? (
            <div className="branch group-name" onClick={() => openInspector(p.id)}>
              <span className="twisty" />
              {p.engine === 'redis' ? <KeyRound size={15} /> : <Braces size={15} />}
              <button className="tree-title">{p.engine === 'redis' ? '键浏览器' : '文档浏览器'}</button>
              <small>
                {p.engine === 'redis' ? 'DB ' + p.database : (cat.collections?.length ?? 0) + ' 个对象'}
              </small>
            </div>
          ) : (
            (['table', 'view'] as const).map((kind) => {
              const objects = matches.filter((t) => t.kind === kind)
              const visible = group[kind] || !!query
              if (query && !objects.length) return null
              return (
                <div key={kind}>
                  <div
                    className="branch group-name"
                    onClick={() => groupSet({ ...group, [kind]: !group[kind] })}
                  >
                    <span className="twisty">{visible ? <ChevronDown /> : <ChevronRight />}</span>
                    {visible ? <FolderOpen size={16} /> : <Folder size={16} />}
                    <button className="tree-title">{kind === 'table' ? '表' : '视图'}</button>
                    <small>{objects.length}</small>
                    {kind === 'table' && !p.readOnly && (
                      <button
                        className="hover-more"
                        title="新建表"
                        onClick={(e) => {
                          e.stopPropagation()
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
                      加载更多
                    </button>
                  )}
                  {visible && !objects.length && (
                    <div className="small-empty">暂无{kind === 'table' ? '表' : '视图'}</div>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
function Detail() {
  const focus = useApp((s) => s.focused),
    height = useApp((s) => s.prefs.detailHeight)
  const table = useApp((s) =>
    focus ? s.catalogs[focus.profile]?.tables.find((t) => t.name === focus.table) : undefined,
  )
  const [fold, collapse] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  if (!focus || !table) return null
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
        <small>{table.columns.length} 列</small>
        <span className="grow" />
        <IconButton
          title="查看表结构"
          small
          size={14}
          icon={TableProperties}
          onClick={(e) => {
            e.stopPropagation()
            void openTable(focus.profile, table.name, 'columns')
          }}
        />
      </div>
      {!fold && (
        <div className="detail-content">
          {table.columns.map((c) => {
            const fk = table.refs.find((f) => f.column === c.name)
            return (
              <button
                key={c.name}
                draggable="true"
                onDragStart={(e) =>
                  e.dataTransfer.setData('text/plain', quote(profileBy(focus.profile)!.engine, c.name))
                }
                title={[
                  c.name,
                  c.type,
                  c.comment,
                  fk ? '→ ' + fk.table + '.' + fk.target : '',
                  '双击插入字段，右键复制',
                ]
                  .filter(Boolean)
                  .join(' · ')}
                onDoubleClick={() => insertText(quote(profileBy(focus.profile)!.engine, c.name))}
                onContextMenu={(e) =>
                  context(e, [
                    { text: '复制字段名', icon: Copy, run: () => copyText(c.name) },
                    {
                      text: '插入编辑器',
                      icon: Code2,
                      run: () => insertText(quote(profileBy(focus.profile)!.engine, c.name)),
                    },
                  ])
                }
              >
                {fk ? <Link2 size={13} className="accent" /> : <TypeIcon f={c} size={13} />}
                <span className="truncate">{c.name}</span>
                <small>{c.type.toLowerCase()}</small>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
function HistoryPanel({ q }: { q: string }) {
  const entries = useApp((s) => s.history)
  const rows = entries.filter((r) => r.sql.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
  return (
    <div className="pane-list">
      {!rows.length && (
        <Empty
          icon={Clock3}
          title={q ? '没有匹配项' : '暂无查询记录'}
          description="手动运行的 SQL 会记录在这里。"
        />
      )}
      {rows.map((h) => (
        <button
          className="log-card"
          key={h.id}
          title={h.sql}
          onClick={() => openSql(h.sql, profileBy(h.profile) ? h.profile : get().connection, '历史查询.sql')}
          onContextMenu={(e) =>
            context(e, [
              { text: '复制 SQL', icon: Copy, run: () => copyText(h.sql) },
              {
                text: '在编辑器中打开',
                icon: FileCode2,
                run: () => openSql(h.sql, profileBy(h.profile) ? h.profile : get().connection),
              },
            ])
          }
        >
          <span>
            <i className={cx('dot', h.error ? 'fail' : 'online')} />
            <strong className="truncate">{h.name}</strong>
            <time>
              {new Date(h.time).toLocaleString('zh-CN', {
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </time>
          </span>
          <code>{h.sql}</code>
          <small>
            {h.error ? '执行失败' : h.count + ' 行'} · {prettyMs(h.duration)}
          </small>
        </button>
      ))}
    </div>
  )
}
export function scriptClick(s: Script) {
  openSql(
    s.sql,
    s.profileId && profileBy(s.profileId) ? s.profileId : get().connection,
    s.name.replace(/\.sql$/i, '') + '.sql',
    s,
  )
}
async function deleteScript(s: Script) {
  if (
    !(await ask({
      title: '删除此脚本？',
      description: s.name + (s.shared ? ' 将从团队脚本库中移除。' : ''),
      accept: '删除',
      danger: true,
    }))
  )
    return
  await call('deleteScript', { id: s.id, shared: s.shared })
  set({ library: await call('library') })
  toast('脚本已删除')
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
              {shared ? '共享脚本' : '个人脚本'} <span>{group.length}</span>
            </h4>
            {group.map((s) => (
              <div key={s.id} className="branch script-item" title={s.sql} onClick={() => scriptClick(s)}>
                <FileCode2 size={15} />
                <button className="tree-title">{s.name}</button>
                {shared && <small>{s.owner}</small>}
                <button
                  className="hover-more"
                  title="管理脚本"
                  onClick={(e) => {
                    e.stopPropagation()
                    popup(e.currentTarget, [
                      { text: '打开脚本', icon: FileCode2, run: () => scriptClick(s) },
                      { text: '复制内容', icon: Copy, run: () => copyText(s.sql) },
                      {
                        text: '删除脚本',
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
                {q ? '没有匹配的脚本' : shared ? '保存脚本时可选择共享' : 'Ctrl + S 保存常用 SQL'}
              </p>
            )}
          </div>
        )
      })}
      <h4>
        <BookOpen size={14} />
        示例查询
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
              title="取消收藏"
              icon={Star}
              size={15}
              className="filled"
              onClick={() => toggleFavorite(id, name)}
            />
          </div>
        ))
      ) : (
        <Empty icon={Star} title="暂无收藏" description="右键点击表或视图，即可添加到收藏夹。" />
      )}
    </div>
  )
}
export function Navigator() {
  const pane = useApp((s) => s.pane),
    width = useApp((s) => s.prefs.width),
    profiles = useApp((s) => s.profiles)
  const [search, setSearch] = useState(''),
    [fold, foldAll] = useState(0)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => setSearch(''), [pane])
  const objects = pane === 'objects',
    q = search.trim().toLowerCase()
  const clear = async () => {
    if (
      await ask({
        title: '清空查询历史？',
        description: '将移除当前工作区的所有执行记录。已保存的脚本不会受影响。',
        danger: true,
        accept: '清空',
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
            <IconButton small icon={ChevronsDownUp} title="全部折叠" onClick={() => foldAll((n) => n + 1)} />
            <IconButton small icon={RefreshCw} title="刷新当前连接" onClick={() => refresh()} />
            <Button
              small
              icon={Plus}
              tone="primary"
              title="新建连接"
              size={17}
              onClick={() => openModal({ kind: 'connection' })}
            />
          </>
        ) : (
          <>
            <IconButton small icon={RefreshCw} title="刷新" onClick={() => changePane(pane)} />
            {pane === 'library' && (
              <IconButton small icon={FilePlus2} title="新建脚本" onClick={() => openSql()} />
            )}
            {pane === 'history' && (
              <IconButton small icon={Trash2} title="清空历史" onClick={() => void clear().catch(report)} />
            )}
          </>
        )}
      </header>
      <div className="side-search input-icon">
        <Search size={14} />
        <input
          placeholder={objects ? '搜索表、视图或字段…' : '搜索…'}
          aria-label="搜索导航项"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {search && (
          <button onClick={() => setSearch('')}>
            <X size={13} />
          </button>
        )}
      </div>
      {objects ? (
        <>
          <div className="tree-scroll">
            {profiles.map((p) => (
              <SchemaTree p={p} key={p.id} query={q} fold={fold} openTick={0} />
            ))}
            {q && <div className="tree-empty">没有匹配的对象</div>}
            <button className="add-profile" onClick={() => openModal({ kind: 'connection' })}>
              <Plus size={15} />
              添加连接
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
