import { Activity, Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ChevronDown,
  CircleAlert,
  Code2,
  Copy,
  Database,
  FileCode2,
  FilePlus2,
  Globe,
  Keyboard,
  KeyRound,
  Braces,
  LoaderCircle,
  LockKeyhole,
  Minus,
  Moon,
  Network,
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
import { engineNames } from '../shared/model'
import { native, setToken } from './api'
import { handleKeys, menus, newConn, palette, toggleSide, toggleTheme } from './commands'
import { Navigator, Rail } from './Navigator'
import { QueryPane } from './QueryPane'
import { TablePane } from './TablePane'
import {
  activeTab,
  context,
  get,
  openModal,
  popup,
  profileBy,
  set,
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
  saveWorkspace,
} from './workbench'
import { Button, cx, Elapsed, Empty, IconButton, Logo, Overlays, Spinner } from './primitives'
import { Dialogs } from './Dialogs'
const MongoPane = lazy(() => import('./MongoPane'))
const RedisPane = lazy(() => import('./RedisPane'))
const RelationPane = lazy(() => import('./RelationPane'))

function Titlebar() {
  const theme = useApp((s) => s.prefs.theme)
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  const mode = useApp((s) => s.info?.mode),
    user = useApp((s) => s.info?.user)
  return (
    <header className="titlebar">
      <div className="brand">
        <Logo size={26} />
        <strong>DBSail</strong>
      </div>
      <div className="menubar">
        {['文件', '编辑', '查询', '数据库', '视图', '帮助'].map((item) => (
          <button key={item} onClick={(e) => popup(e.currentTarget, menus()[item])}>
            {item}
          </button>
        ))}
      </div>
      <span className="grow" />
      <button className="global-search" onClick={palette}>
        <Search size={14} />
        <span className="truncate">搜索表、脚本或命令</span>
        <kbd>Ctrl K</kbd>
      </button>
      <span className="grow" />
      {!native && (
        <span className="web-badge">
          <Globe size={14} />
          {mode === 'team' ? user : '本机工作区'}
        </span>
      )}
      <IconButton icon={Keyboard} title="快捷键" onClick={() => openModal({ kind: 'shortcuts' })} />
      <IconButton icon={dark ? Sun : Moon} title="切换主题" onClick={toggleTheme} />
      {native && (
        <div className="window-buttons">
          <button title="最小化" onClick={() => native?.action('minimize')}>
            <Minus />
          </button>
          <button title="最大化或还原" onClick={() => native?.action('maximize')}>
            <Square />
          </button>
          <button title="退出" onClick={() => native?.action('close')}>
            <X />
          </button>
        </div>
      )}
    </header>
  )
}
function TabItem({ tab, active }: { tab: Tab; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const pending = useApp((s) => s.jobs[tab.profile]?.tab === tab.id)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, tab.pinned])
  const Icon = pending
    ? LoaderCircle
    : tab.kind === 'sql'
      ? FileCode2
      : tab.kind === 'erd'
        ? Network
        : tab.kind === 'redis'
          ? KeyRound
          : tab.kind === 'mongodb'
            ? Braces
            : Table2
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
      title={tab.title + ' · ' + profileBy(tab.profile)?.name}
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
            text: tab.pinned ? '取消固定' : '固定标签',
            icon: tab.pinned ? PinOff : Pin,
            run: () => pinTab(tab.id),
          },
          { text: '关闭标签', icon: X, key: 'Ctrl W', run: () => closeTab(tab.id) },
          {
            text: '关闭其他标签',
            run: () => closeOthers(tab.id),
          },
          {
            text: get().tabs.some((t) => t.pinned) ? '关闭未固定标签' : '关闭全部标签',
            run: () => closeOthers(),
          },
          {
            text: '恢复关闭的标签',
            icon: RotateCcw,
            key: 'Ctrl Shift T',
            disabled: !get().recent.length,
            run: reopenTab,
          },
          null,
          {
            text:
              tab.kind === 'redis' ? '打开键浏览器' : tab.kind === 'mongodb' ? '打开文档浏览器' : '新建查询',
            icon: FilePlus2,
            run: () => openSql('', tab.profile),
          },
          ...(tab.kind === 'sql'
            ? [
                {
                  text: '复制为新查询',
                  icon: Copy,
                  run: () => openSql(tab.sql, tab.profile, tab.title.replace(/\.sql$/i, '') + ' 副本.sql'),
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
      <span className="truncate">{tab.title}</span>
      <button
        className={cx('tab-close', tabWithChanges(tab) && 'dirty')}
        title={'关闭 ' + tab.title}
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
  return (
    <div className="tab-strip">
      {hidden && <IconButton title="显示侧边栏" icon={PanelLeft} onClick={toggleSide} />}
      <div
        className="tabs"
        role="tablist"
        onWheel={(e) => {
          e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        {tabs.map((t) => (
          <TabItem tab={t} key={t.id} active={active === t.id} />
        ))}
      </div>
      <IconButton title="新建查询  Ctrl+T" icon={Plus} size={17} onClick={() => openSql()} />
      <span className="grow" />
      {tabs.length > 0 && (
        <IconButton
          icon={ChevronDown}
          title="所有标签"
          onClick={(e) =>
            popup(
              e.currentTarget,
              tabs.map((t) => ({ text: t.title, checked: t.id === active, run: () => activate(t.id) })),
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
  const line = useApp((s) => s.line),
    col = useApp((s) => s.column),
    sel = useApp((s) => s.selection),
    side = useApp((s) => s.hideSide)
  return (
    <footer className="statusbar">
      <button title="切换侧边栏  Ctrl+B" onClick={toggleSide}>
        {side ? <PanelLeft size={14} /> : <PanelLeftClose size={14} />}
      </button>
      <button onClick={() => set({ pane: 'objects', hideSide: false })}>
        <i className={cx('dot', !!cat && 'online')} />
        {cat ? '已连接' : '未连接'}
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
          只读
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
            {line} 行，{col} 列{sel ? ' · 已选 ' + sel + ' 字符' : ''}
          </span>
          <span className="sep" />
          <span>UTF-8</span>
          <span>LF</span>
          <button title="编辑器设置" onClick={() => openModal({ kind: 'settings' })}>
            <Code2 size={13} />
            {p ? engineNames[p.engine] : 'SQL'}
          </button>
        </>
      )}
      {t?.kind === 'table' && (
        <span>
          {t.table} · {t.page?.fields.length || 0} 列
        </span>
      )}
    </footer>
  )
}
function Workspace() {
  const tabs = useApp((s) => s.tabs)
  const hidden = useApp((s) => s.hideSide),
    tab = useApp((s) => activeTab(s))
  return (
    <>
      <Titlebar />
      <div className="app-main">
        <Rail />
        {!hidden && <Navigator />}
        <main>
          <Tabs />
          <Suspense fallback={<Spinner />}>
            {tabs.map((t) =>
              t.kind === 'redis' || t.kind === 'mongodb' ? (
                <Activity key={t.id} mode={t.id === tab?.id ? 'visible' : 'hidden'}>
                  {t.kind === 'redis' ? <RedisPane tab={t} /> : <MongoPane tab={t} />}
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
                title="打开一张表或新建查询"
                description="双击左侧的表查看数据，或按 Ctrl + K 搜索工作区。"
                icon={FileCode2}
              >
                <div className="row">
                  <Button icon={Plus} tone="primary" onClick={() => openSql()}>
                    新建查询
                  </Button>
                  <Button icon={Database} onClick={newConn}>
                    新建连接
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
  const auth = useApp((s) => s.auth),
    error = useApp((s) => s.startupError)
  const [key, change] = useState('')
  return (
    <div className="gate">
      <div className="brand">
        <Logo size={41} />
        <strong>DBSail</strong>
      </div>
      {auth ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            setToken(key)
            void boot()
          }}
        >
          <h2>进入数据库工作区</h2>
          <p>{error}</p>
          <input
            autoFocus
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => change(e.target.value)}
            placeholder="个人访问密钥"
          />
          <Button type="submit" tone="primary" disabled={!key.trim()}>
            进入工作区
          </Button>
        </form>
      ) : error ? (
        <>
          <p className="inline-error">{error}</p>
          <Button onClick={boot}>重试</Button>
        </>
      ) : (
        <Spinner text="正在打开工作区…" />
      )}
      {native && (
        <Button tone="ghost" onClick={() => native?.action('quit')}>
          退出
        </Button>
      )}
    </div>
  )
}
export function App() {
  const info = useApp((s) => s.info),
    signingOut = useApp((s) => s.signingOut),
    prefs = useApp((s) => s.prefs)
  useEffect(() => {
    const os = matchMedia('(prefers-color-scheme: dark)')
    function theme() {
      document.documentElement.dataset.theme =
        prefs.theme === 'system' ? (os.matches ? 'dark' : 'light') : prefs.theme
      document.documentElement.dataset.density = prefs.density
    }
    theme()
    os.addEventListener('change', theme)
    return () => os.removeEventListener('change', theme)
  }, [prefs.theme, prefs.density])
  useEffect(() => {
    void boot()
    const unsubscribe = native?.onClose(() => void requestClose())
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
      unsubscribe?.()
      off()
      window.removeEventListener('keydown', handleKeys, true)
      window.removeEventListener('beforeunload', before)
    }
  }, [])
  if (signingOut)
    return (
      <div className="gate">
        <Spinner text="正在退出登录…" />
      </div>
    )
  return (
    <div className={cx('app', native ? 'desktop' : 'browser')}>
      {info ? <Workspace /> : <Gate />}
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
          <h2>工作台遇到问题</h2>
          <p className="inline-error">{this.state.err.message}</p>
          <Button onClick={() => location.reload()}>重新加载</Button>
          {native && <Button onClick={() => native?.action('quit')}>退出</Button>}
        </div>
      )
    return this.props.children
  }
}
