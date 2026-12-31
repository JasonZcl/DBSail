import { Login, enterWorkspace } from './workspace/Login'
import { ConnectionSync } from './workspace/ConnectionSync'
import { canSwitchDatabase } from '../shared/model'
import { sourceId, targetPath } from '../shared/connections/connectionScope'
import { tr, shortcut, asTheme, columnCount } from '../shared/i18n'
import {
  Activity,
  Component,
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  ChevronDown,
  CircleAlert,
  Code2,
  Copy,
  Database,
  FileCode2,
  EyeOff,
  FilePlus2,
  Globe,
  Languages,
  Keyboard,
  KeyRound,
  Braces,
  LoaderCircle,
  LockKeyhole,
  Minus,
  Moon,
  Network,
  ChartSpline,
  PanelLeft,
  PanelLeftClose,
  Pin,
  PinOff,
  RotateCcw,
  Plus,
  Search,
  Square,
  Sun,
  Table2,
  X,
} from 'lucide-react'
import { engineNames, inspectorNames } from '../shared/model'
import { changeLanguage, useAppearance, useLanguage } from './appearance'
import { isMac, native, shareCode } from './api'
import { handleKeys, menus, newConn, palette, toggleSide, toggleTheme } from './commands'
import { Navigator, Rail } from './catalog/Navigator'
import { QueryPane } from './query/QueryPane'
import { TablePane } from './grid/TablePane'
import {
  activeTab,
  context,
  get,
  openModal,
  popup,
  profileBy,
  set,
  tabTitle,
  tabWithChanges,
  useApp,
  type Tab,
} from './state'
import {
  activate,
  boot,
  closeTab,
  closeOthers,
  moveTab,
  pinTab,
  reopenTab,
  hasRisk,
  openSql,
  requestClose,
  retryCollections,
  openDataDirectory,
  saveWorkspace,
} from './workbench'
import { Button, cx, Elapsed, Empty, IconButton, Logo, Overlays, Spinner } from './primitives'
import { Dialogs } from './Dialogs'
const SharedPage = lazy(() => import('./workspace/reports/SharedPage'))
const MetricsPane = lazy(() => import('./explore/metrics/MetricsPane'))
const GraphPane = lazy(() => import('./explore/GraphPane'))
const SearchPane = lazy(() => import('./explore/SearchPane'))
const MongoPane = lazy(() => import('./explore/MongoPane'))
const RedisPane = lazy(() => import('./explore/RedisPane'))
const RelationPane = lazy(() => import('./schema/RelationPane'))

function LanguageButton() {
  const lang = useLanguage()
  const english = lang === 'en'
  return (
    <button
      type="button"
      className="language-button"
      title={english ? '切换到中文' : 'Switch to English'}
      aria-label={english ? '切换到中文' : 'Switch to English'}
      onClick={() => {
        if (get().toast?.tone !== 'error') set({ toast: undefined })
        changeLanguage(english ? 'zh-CN' : 'en')
      }}
    >
      <Languages size={15} />
      <span lang={english ? 'zh-CN' : 'en'}>{english ? '中文' : 'EN'}</span>
    </button>
  )
}
function Titlebar({ dark }: { dark: boolean }) {
  const linked = useApp((s) => s.info?.linked)
  const mode = useApp((s) => s.info?.mode),
    user = useApp((s) => s.info?.user)
  return (
    <header className="titlebar">
      <div className="brand">
        <Logo size={26} />
        <strong>DBSail</strong>
      </div>
      <div className="menubar">
        {[tr('文件'), tr('编辑'), tr('查询'), tr('数据库'), tr('视图'), tr('帮助')].map((item) => (
          <button key={item} onClick={(e) => popup(e.currentTarget, menus()[item])}>
            {item}
          </button>
        ))}
      </div>
      <span className="grow" />
      <button className="global-search" onClick={palette}>
        <Search size={14} />
        <span className="truncate">{tr('搜索表、脚本或命令')}</span>
        <kbd>{shortcut('Ctrl K')}</kbd>
      </button>
      <span className="grow" />
      {!native &&
        (mode === 'team' ? (
          <button className="web-badge" title={tr('团队工作区')} onClick={() => openModal({ kind: 'team' })}>
            <Globe size={14} />
            <span className="truncate">{user}</span>
          </button>
        ) : (
          <span className="web-badge">
            <Globe size={14} />
            {linked ? tr('桌面连接同步中') : tr('本机工作区')}
          </span>
        ))}
      <LanguageButton />
      <IconButton icon={Keyboard} title={tr('快捷键')} onClick={() => openModal({ kind: 'shortcuts' })} />
      <IconButton icon={dark ? Sun : Moon} title={tr('切换主题')} onClick={toggleTheme} />
      {native && !isMac && (
        <div className="window-buttons">
          <button title={tr('最小化')} onClick={() => native?.action('minimize')}>
            <Minus />
          </button>
          <button title={tr('最大化或还原')} onClick={() => native?.action('maximize')}>
            <Square />
          </button>
          <button title={tr('退出')} onClick={() => native?.action('close')}>
            <X />
          </button>
        </div>
      )}
    </header>
  )
}
function TabItem({ tab, active, detail }: { tab: Tab; active: boolean; detail?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const pending = useApp((s) => s.jobs[tab.profile]?.tab === tab.id)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, tab.pinned, detail])
  const Icon = pending
    ? LoaderCircle
    : tab.kind === 'sql'
      ? tab.temporary
        ? EyeOff
        : FileCode2
      : tab.kind === 'erd'
        ? Network
        : tab.kind === 'redis'
          ? KeyRound
          : tab.kind === 'mongodb'
            ? Braces
            : tab.kind === 'table'
              ? Table2
              : tab.kind === 'prometheus'
                ? ChartSpline
                : tab.kind === 'neo4j'
                  ? Network
                  : Search
  return (
    <div
      role="tab"
      ref={ref}
      tabIndex={0}
      aria-selected={active}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-dbsail-tab', tab.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-dbsail-tab')) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
        }
      }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData('application/x-dbsail-tab')
        if (id) {
          e.preventDefault()
          moveTab(id, tab.id)
        }
      }}
      className={cx('tab', tab.kind, tab.pinned && 'pinned', active && 'active')}
      title={tabTitle(tab) + ' · ' + profileBy(tab.profile)?.name}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault()
          void closeTab(tab.id)
        }
      }}
      onClick={() => {
        if (!active) activate(tab.id)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') activate(tab.id)
      }}
      onContextMenu={(e) =>
        context(e, [
          {
            text: tab.pinned ? tr('取消固定') : tr('固定标签'),
            icon: tab.pinned ? PinOff : Pin,
            run: () => pinTab(tab.id),
          },
          { text: tr('关闭标签'), icon: X, key: shortcut('Ctrl W'), run: () => closeTab(tab.id) },
          {
            text: tr('关闭其他标签'),
            run: () => closeOthers(tab.id),
          },
          {
            text: get().tabs.some((t) => t.pinned) ? tr('关闭未固定标签') : tr('关闭全部标签'),
            run: () => closeOthers(),
          },
          {
            text: tr('恢复关闭的标签'),
            icon: RotateCcw,
            key: shortcut('Ctrl Shift T'),
            disabled: !get().recent.length,
            run: reopenTab,
          },
          null,
          {
            text:
              tab.kind === 'sql' || tab.kind === 'table' || tab.kind === 'erd'
                ? tr('新建查询')
                : tr('打开') + inspectorNames[tab.kind],
            icon: FilePlus2,
            run: () => openSql('', tab.profile),
          },
          ...(tab.kind === 'sql'
            ? [
                {
                  text: tr('复制为新查询'),
                  icon: Copy,
                  run: () =>
                    openSql(
                      tab.sql,
                      tab.profile,
                      tabTitle(tab).replace(/\.sql$/i, '') + tr(' 副本.sql'),
                      undefined,
                      tab.temporary,
                    ),
                },
              ]
            : []),
        ])
      }
    >
      {tab.pinned && !pending ? (
        <Pin size={14} className="tab-pin" />
      ) : (
        <Icon size={16} className={pending ? 'spin' : 'tab-icon'} />
      )}
      {detail ? (
        <span className="tab-caption">
          <span className="truncate">{tabTitle(tab)}</span>
          <small className="truncate">{detail}</small>
        </span>
      ) : (
        <span className="truncate">{tabTitle(tab)}</span>
      )}
      <button
        className={cx('tab-close', tabWithChanges(tab) && 'dirty')}
        title={tr('关闭 ') + tabTitle(tab)}
        onClick={(e) => {
          e.stopPropagation()
          void closeTab(tab.id)
        }}
      >
        <X size={13} />
      </button>
    </div>
  )
}
function Tabs() {
  const tabs = useApp((s) => s.tabs),
    active = useApp((s) => s.active),
    hidden = useApp((s) => s.hideSide)
  const byTitle = new Map<string, Set<string>>()
  for (const t of tabs) {
    const name = tabTitle(t)
    const profiles = byTitle.get(name) ?? new Set<string>()
    profiles.add(t.profile)
    byTitle.set(name, profiles)
  }
  function detail(tab: Tab) {
    const same = byTitle.get(tabTitle(tab))
    if (!same || same.size < 2) return
    const p = profileBy(tab.profile)
    if (!p) return
    if (!canSwitchDatabase(p.engine)) return p.name
    const scope = targetPath(p)
    return [...same].every((id) => sourceId(id) === sourceId(p.id))
      ? scope
      : profileBy(sourceId(p.id))?.name + ' · ' + scope
  }
  return (
    <div className="tab-strip">
      {hidden && <IconButton title={tr('显示侧边栏')} icon={PanelLeft} onClick={toggleSide} />}
      <div
        className="tabs"
        role="tablist"
        onWheel={(e) => {
          e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        {tabs.map((t) => (
          <TabItem tab={t} key={t.id} active={active === t.id} detail={detail(t)} />
        ))}
      </div>
      <IconButton title={tr('新建查询  Ctrl+T')} icon={Plus} size={17} onClick={() => openSql()} />
      <span className="grow" />
      {tabs.length > 0 && (
        <IconButton
          icon={ChevronDown}
          title={tr('所有标签')}
          onClick={(e) =>
            popup(
              e.currentTarget,
              tabs.map((t) => ({
                text: tabTitle(t),
                key: detail(t),
                checked: t.id === active,
                run: () => activate(t.id),
              })),
              'right',
            )
          }
        />
      )}
    </div>
  )
}
function StatusBar() {
  const t = useApp((s) => activeTab(s)),
    id = useApp((s) => activeTab(s)?.profile || s.connection),
    p = profileBy(id)
  const cat = useApp((s) => s.catalogs[id]),
    job = useApp((s) => s.jobs[id])
  // A retained page may describe the previous schema while edits are being
  // recovered. Only the live catalog can supply the current column count.
  const tableName = t?.kind === 'table' ? t.table : undefined
  const table = useMemo(
    () => (tableName === undefined ? undefined : cat?.tables.find((obj) => obj.name === tableName)),
    [cat, tableName],
  )
  const line = useApp((s) => s.line),
    col = useApp((s) => s.column),
    sel = useApp((s) => s.selection),
    side = useApp((s) => s.hideSide)
  return (
    <footer className="statusbar">
      <button title={tr('切换侧边栏  Ctrl+B')} onClick={toggleSide}>
        {side ? <PanelLeft size={14} /> : <PanelLeftClose size={14} />}
      </button>
      <button onClick={() => set({ pane: 'objects', hideSide: false })}>
        <i className={cx('dot', !!cat && 'online')} />
        {cat ? tr('已连接') : tr('未连接')}
      </button>
      {p && (
        <>
          <span className="sep" />
          <span>{p.name}</span>
          <span className="muted">{cat?.version || engineNames[p.engine]}</span>
        </>
      )}
      {p?.readOnly && (
        <span>
          <LockKeyhole size={12} />
          {tr('只读')}
        </span>
      )}
      {job && (
        <span className="accent">
          <LoaderCircle className="spin" size={12} />
          {job.action} <Elapsed start={job.start} />
        </span>
      )}
      <span className="grow" />
      {t?.kind === 'sql' && (
        <>
          <span>
            {tr('第 {0} 行，第 {1} 列', line, col)}
            {sel ? tr(' · 已选 {0} 字符', sel) : ''}
          </span>
          <span className="sep" />
          <span>UTF-8</span>
          <span>LF</span>
          <button title={tr('编辑器设置')} onClick={() => openModal({ kind: 'settings' })}>
            <Code2 size={13} />
            {p ? engineNames[p.engine] : 'SQL'}
          </button>
        </>
      )}
      {t?.kind === 'table' && (
        <span>
          {t.table}
          {table && !table.columnError && ' · ' + columnCount(table.columns.length)}
        </span>
      )}
    </footer>
  )
}
function StorageBanner() {
  const warnings = useApp((s) => s.storageWarnings)
  const [busy, wait] = useState(false)
  if (!Object.keys(warnings).length) return null
  return (
    <div className="storage-banner" role="alert">
      <CircleAlert size={16} />
      <div className="grow">
        <strong>{tr('部分工作区文件暂不可用')}</strong>
        <span>{Object.values(warnings).join(' · ')}</span>
        <small>{tr('可继续使用其他功能。请从备份恢复异常文件后重试，当前标签不会关闭。')}</small>
      </div>
      {native && (
        <Button small onClick={openDataDirectory}>
          {tr('打开数据目录')}
        </Button>
      )}
      <Button
        small
        busy={busy}
        disabled={busy}
        onClick={async () => {
          wait(true)
          try {
            await retryCollections()
          } finally {
            wait(false)
          }
        }}
      >
        {tr('重试')}
      </Button>
    </div>
  )
}
function Workspace({ dark }: { dark: boolean }) {
  const tabs = useApp((s) => s.tabs)
  const hidden = useApp((s) => s.hideSide),
    tab = useApp((s) => activeTab(s))
  return (
    <>
      <Titlebar dark={dark} />
      <StorageBanner />
      <ConnectionSync />
      <div className="app-main">
        <Rail />
        {!hidden && <Navigator />}
        <main>
          <Tabs />
          <Suspense fallback={<Spinner />}>
            {tabs.map((t) =>
              t.kind !== 'sql' && t.kind !== 'table' && t.kind !== 'erd' ? (
                <Activity key={t.id} mode={t.id === tab?.id ? 'visible' : 'hidden'}>
                  {t.kind === 'redis' ? (
                    <RedisPane tab={t} />
                  ) : t.kind === 'mongodb' ? (
                    <MongoPane tab={t} />
                  ) : t.kind === 'neo4j' ? (
                    <GraphPane tab={t} />
                  ) : t.kind === 'prometheus' ? (
                    <MetricsPane tab={t} />
                  ) : (
                    <SearchPane tab={t} />
                  )}
                </Activity>
              ) : null,
            )}
            {tab ? (
              tab.kind === 'sql' ? (
                <QueryPane tab={tab} key={tab.id} />
              ) : tab.kind === 'table' ? (
                <TablePane tab={tab} key={tab.id} />
              ) : tab.kind === 'erd' ? (
                <RelationPane tab={tab} key={tab.id} />
              ) : null
            ) : (
              <Empty
                title={tr('打开一张表或新建查询')}
                description={tr('双击左侧的表查看数据，或按 Ctrl + K 搜索工作区。')}
                icon={FileCode2}
              >
                <div className="row">
                  <Button icon={Plus} tone="primary" onClick={() => openSql()}>
                    {tr('新建查询')}
                  </Button>
                  <Button icon={Database} onClick={newConn}>
                    {tr('新建连接')}
                  </Button>
                </div>
              </Empty>
            )}
          </Suspense>
        </main>
      </div>
      <StatusBar />
      <Dialogs />
    </>
  )
}
function Gate() {
  const theme = useApp((s) => s.prefs.theme)
  const auth = useApp((s) => s.auth),
    error = useApp((s) => s.startupError)
  return (
    <div className="gate">
      <div className="brand">
        <Logo size={41} />
        <strong>DBSail</strong>
      </div>
      <div className="gate-appearance">
        <select
          aria-label={tr('外观')}
          value={theme}
          onChange={(e) => set({ prefs: { ...get().prefs, theme: asTheme(e.target.value) } })}
        >
          <option value="system">{tr('跟随系统')}</option>
          <option value="light">{tr('浅色')}</option>
          <option value="dark">{tr('深色')}</option>
        </select>
        <LanguageButton />
      </div>
      {auth ? (
        <Login error={error} />
      ) : error ? (
        <>
          <p className="inline-error">{error}</p>
          {native && <Button onClick={openDataDirectory}>{tr('打开数据目录')}</Button>}
          <Button onClick={boot}>{tr('重试')}</Button>
        </>
      ) : (
        <Spinner text={tr('正在打开工作区…')} />
      )}
      {native && (
        <Button tone="ghost" onClick={() => native?.action('quit')}>
          {tr('退出')}
        </Button>
      )}
    </div>
  )
}
export function App() {
  const info = useApp((s) => s.info),
    signingOut = useApp((s) => s.signingOut),
    prefs = useApp((s) => s.prefs)
  const theme = useAppearance(prefs.theme, prefs.density)
  useEffect(() => {
    if (shareCode !== undefined) return
    void enterWorkspace()
    const unsubscribe = native?.onClose(() => void requestClose())
    const stopCommands = native?.onCommand((command) => {
      if (!get().info || get().prompt || get().modal || get().signingOut) return
      openModal({ kind: command })
    })
    let save: ReturnType<typeof setTimeout>
    const off = useApp.subscribe((s, prev) => {
      if (s.tabs !== prev.tabs || s.active !== prev.active) {
        clearTimeout(save)
        save = setTimeout(saveWorkspace, 850)
      }
    })
    const before = (e: BeforeUnloadEvent) => {
      if (get().signingOut) return
      const written = saveWorkspace()
      if (!native && (written === false || hasRisk())) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('keydown', handleKeys, true)
    window.addEventListener('beforeunload', before)
    return () => {
      clearTimeout(save)
      stopCommands?.()
      unsubscribe?.()
      off()
      window.removeEventListener('keydown', handleKeys, true)
      window.removeEventListener('beforeunload', before)
    }
  }, [])
  if (shareCode !== undefined)
    return (
      <Suspense fallback={<Spinner />}>
        <SharedPage token={shareCode} gate={<Gate />} />
      </Suspense>
    )
  if (signingOut)
    return (
      <div className="gate">
        <Spinner text={tr('正在退出登录…')} />
      </div>
    )
  return (
    <div className={cx('app', native ? 'desktop' : 'browser', isMac && 'mac')}>
      {info ? <Workspace dark={theme === 'dark'} /> : <Gate />}
      <Overlays />
    </div>
  )
}
export class ErrorBoundary extends Component<{ children: ReactNode }, { err?: Error }> {
  state: { err?: Error } = {}
  static getDerivedStateFromError(err: Error) {
    return { err }
  }
  render() {
    if (this.state.err)
      return (
        <div className="gate">
          <CircleAlert size={32} />
          <h2>{tr('工作台遇到问题')}</h2>
          <p className="inline-error">{this.state.err.message}</p>
          <Button onClick={() => location.reload()}>{tr('重新加载')}</Button>
          {native && <Button onClick={() => native?.action('quit')}>{tr('退出')}</Button>}
        </div>
      )
    return this.props.children
  }
}
