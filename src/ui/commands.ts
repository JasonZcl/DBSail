import { tr, shortcut } from '../shared/i18n'
import { sourceId } from '../shared/connections/connectionScope'
import {
  AlignLeft,
  ArrowRightLeft,
  HardDriveDownload,
  BookOpen,
  CircleHelp,
  Code,
  Command,
  Database,
  Download,
  FileCode2,
  EyeOff,
  FilePlus2,
  FolderOpen,
  FolderCog,
  Globe,
  GitCompareArrows,
  ListChecks,
  LayoutDashboard,
  History,
  Keyboard,
  ListTree,
  Moon,
  Network,
  PanelLeft,
  Play,
  Redo2,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Square,
  Sun,
  Table2,
  Undo2,
  Upload,
  X,
} from 'lucide-react'
import { openSearchPanel } from '@codemirror/search'
import { undo, redo, toggleComment, selectAll } from '@codemirror/commands'
import { activeTab, get, openModal, prefs, profileBy, report, set, type MenuEntry } from './state'
import {
  cancel,
  closeTab,
  reopenTab,
  pinTab,
  downloadScript,
  undoGrid,
  importScript,
  reloadTable,
  openER,
  openSql,
  openTemporary,
  refresh,
  requestClose,
  runQuery,
  saveScript,
} from './workbench'
import { formatSql, jumpToTable, showUsages } from './query/SqlEditor'
import { editor } from './query/editorBridge'
import { backupTitle, hasNativeDump } from '../shared/data/backup'
import { isFileEngine, isNonSql, inspectorNames, canSwitchDatabase, isSearch } from '../shared/model'
import { native } from './api'
import { changePane } from './catalog/Navigator'

export function toggleTheme() {
  const dark = document.documentElement.dataset.theme === 'dark'
  prefs({ theme: dark ? 'light' : 'dark' })
}
export const toggleSide = () => set((s) => ({ hideSide: !s.hideSide }))
export const newConn = () => openModal({ kind: 'connection' })
export const palette = () => openModal({ kind: 'palette' })
export function menus(): Record<string, MenuEntry[]> {
  const s = get(),
    t = activeTab(),
    // Commands acting on an editor or grid must use the same target shown
    // in its toolbar, even if another object was inspected in the tree.
    id = t?.profile ?? s.connection,
    p = profileBy(id),
    view = editor.current
  const sql = t?.kind === 'sql' ? t : null
  const grid = t?.kind === 'table' && t.section === 'rows' ? t : undefined
  const redis = p?.engine === 'redis',
    mongo = p?.engine === 'mongodb',
    nonSql = isNonSql(p?.engine)
  const canEdit = p && !p.readOnly && !!s.catalogs[id]
  const tabTable = t?.kind === 'table' ? t.table : undefined
  const dark = document.documentElement.dataset.theme === 'dark'
  return {
    [tr('文件')]: [
      {
        text: tr('新建连接…'),
        key: shortcut('Ctrl N'),
        icon: Database,
        disabled: s.info?.membership?.role === 'viewer',
        run: newConn,
      },
      {
        text: p && isNonSql(p.engine) ? tr('打开') + inspectorNames[p.engine] : tr('新建查询'),
        key: shortcut('Ctrl T'),
        icon: FilePlus2,
        run: () => openSql(),
      },
      { text: tr('新建临时查询'), icon: EyeOff, disabled: nonSql, run: () => openTemporary(id) },
      { text: tr('打开 SQL 文件…'), key: shortcut('Ctrl O'), icon: FolderOpen, run: importScript },
      null,
      {
        text: tr('保存脚本…'),
        key: shortcut('Ctrl S'),
        icon: Save,
        disabled: !sql || !!sql.switchingTo,
        run: () => sql && saveScript(sql),
      },
      {
        text: tr('另存为…'),
        key: shortcut('Ctrl Shift S'),
        disabled: !sql || !!sql.switchingTo,
        run: () => sql && saveScript(sql, true),
      },
      { text: tr('下载 SQL 文件'), icon: Download, disabled: !sql, run: () => sql && downloadScript(sql) },
      null,
      { text: t?.pinned ? tr('取消固定') : tr('固定标签'), disabled: !t, run: () => t && pinTab(t.id) },
      {
        text: tr('关闭标签'),
        key: shortcut('Ctrl W'),
        icon: X,
        disabled: !t,
        run: () => t && closeTab(t.id),
      },
      {
        text: tr('恢复关闭的标签'),
        key: shortcut('Ctrl Shift T'),
        disabled: !s.recent.length,
        run: reopenTab,
      },
      { text: tr('报表仪表板…'), icon: LayoutDashboard, run: () => openModal({ kind: 'dashboard' }) },
      ...(s.info?.mode === 'team'
        ? [{ text: tr('团队工作区…'), icon: Globe, run: () => openModal({ kind: 'team' }) }]
        : []),
      ...(native
        ? [{ text: tr('管理浏览器工作区…'), icon: Settings2, run: () => openModal({ kind: 'webService' }) }]
        : []),
      native
        ? { text: tr('浏览器工作区'), icon: Globe, run: () => native?.action('open-web').catch(report) }
        : { text: tr('退出登录'), run: requestClose },
    ],
    [tr('编辑')]: [
      {
        text: tr('撤销'),
        key: shortcut('Ctrl Z'),
        icon: Undo2,
        disabled: grid ? !grid.undo?.length : !view,
        run: () => (grid ? undoGrid(grid, 'undo') : view && undo(view)),
      },
      {
        text: tr('重做'),
        key: shortcut('Ctrl Y'),
        icon: Redo2,
        disabled: grid ? !grid.redo?.length : !view,
        run: () => (grid ? undoGrid(grid, 'redo') : view && redo(view)),
      },
      { text: tr('全选'), key: shortcut('Ctrl A'), disabled: !view, run: () => view && selectAll(view) },
      null,
      {
        text: tr('查找和替换'),
        key: shortcut('Ctrl F'),
        icon: Search,
        disabled: !view,
        run: () => view && openSearchPanel(view),
      },
      {
        text: tr('切换注释'),
        key: shortcut('Ctrl /'),
        icon: Code,
        disabled: !view,
        run: () => view && toggleComment(view),
      },
      {
        text: tr('格式化 SQL'),
        key: shortcut('Ctrl Alt L'),
        icon: AlignLeft,
        disabled: !view,
        run: formatSql,
      },
      {
        text: tr('个人 SQL 模板'),
        icon: FileCode2,
        disabled: !sql || !view || nonSql,
        run: () => sql && openModal({ kind: 'templates', tab: sql.id }),
      },
      { text: tr('跳转到表结构'), key: 'F12', icon: Table2, disabled: !view, run: jumpToTable },
      {
        text: tr('查找表引用…'),
        key: shortcut('Alt F7'),
        icon: Search,
        disabled: !view && !tabTable,
        run: showUsages,
      },
    ],
    [tr('查询')]: [
      {
        text: tr('可视化查询…'),
        icon: ListChecks,
        disabled: !s.catalogs[id]?.tables.length,
        run: () => openModal({ kind: 'builder', profile: id, table: tabTable }),
      },
      {
        text: tr('运行当前或选中语句'),
        key: shortcut('Ctrl Enter'),
        icon: Play,
        disabled: !sql || !!sql.switchingTo,
        run: () => runQuery(),
      },
      {
        text: tr('运行全部 SQL'),
        key: shortcut('Ctrl Shift Enter'),
        icon: FileCode2,
        disabled: !sql || !!sql.switchingTo,
        run: () => runQuery('all'),
      },
      {
        text: tr('解释执行计划'),
        key: shortcut('Ctrl Alt E'),
        icon: ListTree,
        disabled: !sql || !!sql.switchingTo,
        run: () => runQuery('explain'),
      },
      {
        text: tr('停止执行'),
        icon: Square,
        disabled: !t || !s.jobs[t.profile],
        run: () => t && cancel(t.profile),
      },
      null,
      { text: tr('查询历史'), icon: History, run: () => changePane('history') },
      { text: tr('脚本库'), icon: BookOpen, run: () => changePane('library') },
    ],
    [tr('数据库')]: [
      {
        text: tr('新建连接…'),
        icon: Database,
        disabled: s.info?.membership?.role === 'viewer',
        run: newConn,
      },
      { text: tr('管理连接…'), icon: FolderCog, run: () => openModal({ kind: 'manageConnections' }) },
      {
        text:
          p?.engine === 'postgres'
            ? tr('选择数据库或架构')
            : p?.engine === 'oracle'
              ? tr('打开其他架构…')
              : tr('打开其他数据库…'),
        icon: Database,
        disabled:
          !p ||
          !canSwitchDatabase(p.engine) ||
          (!s.catalogs[id] && !s.sourceTrees[sourceId(id)]) ||
          !!s.jobs[id] ||
          !!sql?.switchingTo,
        run: () => openModal({ kind: 'sibling', profile: id, tab: sql?.profile === id ? sql.id : undefined }),
      },
      {
        text: redis
          ? tr('刷新键列表')
          : mongo
            ? tr('刷新集合列表')
            : isSearch(p?.engine)
              ? tr('刷新索引列表')
              : p?.engine === 'prometheus'
                ? tr('刷新指标列表')
                : p?.engine === 'neo4j'
                  ? tr('刷新图结构')
                  : tr('刷新数据库结构'),
        key: 'F5',
        icon: RefreshCw,
        run: () => (t?.kind === 'table' ? reloadTable(t) : refresh(id)),
      },
      {
        text: tr('新建表…'),
        icon: Table2,
        disabled: !canEdit,
        run: () => openModal({ kind: 'designer', profile: id }),
      },
      { text: tr('数据库关系图'), icon: Network, disabled: nonSql, run: () => openER(id) },
      {
        text: tr('搜索数据库对象…'),
        icon: Search,
        key: shortcut('Ctrl Shift O'),
        disabled: nonSql || (!s.catalogs[id] && !s.sourceTrees[sourceId(id)]),
        run: () => openModal({ kind: 'objectSearch', profile: id }),
      },
      {
        text: tr('跨表查找数据…'),
        icon: Search,
        disabled: nonSql || !s.catalogs[id] || !!s.jobs[id] || !!s.tx[id],
        run: () => openModal({ kind: 'catalogTools', profile: id, tool: 'search' }),
      },
      {
        text: tr('导出数据字典…'),
        icon: BookOpen,
        disabled: nonSql || !s.catalogs[id],
        run: () => openModal({ kind: 'catalogTools', profile: id, tool: 'dictionary' }),
      },
      null,
      {
        text: tr('从文件导入数据…'),
        icon: Upload,
        disabled: !canEdit,
        run: () => openModal({ kind: 'import', profile: id, table: tabTable }),
      },
      {
        text: tr('数据库结构比对…'),
        disabled: nonSql,
        icon: GitCompareArrows,
        run: () => openModal({ kind: 'compare', profile: id }),
      },
      {
        text: tr('表数据比对…'),
        disabled: nonSql,
        icon: Table2,
        run: () => openModal({ kind: 'match', profile: id, table: tabTable }),
      },
      {
        text: tr('跨库数据传输…'),
        disabled: nonSql,
        icon: ArrowRightLeft,
        run: () =>
          openModal({
            kind: 'transfer',
            profile: id,
            table: tabTable,
            sourceView: t?.kind === 'table' && t.profile === id ? t.browse : undefined,
          }),
      },
      {
        text: p ? backupTitle(p.engine) + '…' : tr('备份数据库…'),
        icon: HardDriveDownload,
        disabled:
          !p ||
          (!isFileEngine(p.engine) && !(native && hasNativeDump(p.engine))) ||
          (p.engine !== 'duckdb' && !s.catalogs[id]),
        run: () => openModal({ kind: 'backup', profile: id }),
      },
    ],
    [tr('视图')]: [
      { text: tr('全局搜索'), key: shortcut('Ctrl K'), icon: Command, run: palette },
      { text: tr('切换侧边栏'), key: shortcut('Ctrl B'), icon: PanelLeft, run: toggleSide },
      { text: tr('编辑器自动换行'), checked: s.prefs.wrap, run: () => prefs({ wrap: !s.prefs.wrap }) },
      { text: dark ? tr('切换浅色主题') : tr('切换深色主题'), icon: dark ? Sun : Moon, run: toggleTheme },
      null,
      {
        text: tr('偏好设置'),
        key: shortcut('Ctrl ,'),
        icon: Settings2,
        run: () => openModal({ kind: 'settings' }),
      },
    ],
    [tr('帮助')]: [
      { text: tr('使用帮助'), key: 'F1', icon: CircleHelp, run: () => openModal({ kind: 'help' }) },
      { text: tr('快捷键'), icon: Keyboard, run: () => openModal({ kind: 'shortcuts' }) },
      null,
      { text: tr('关于 DBSail'), run: () => openModal({ kind: 'about' }) },
    ],
  }
}
export function handleKeys(e: KeyboardEvent) {
  // Holding the execution shortcut must not repeat a write or carry the
  // shortcut into a new editor or confirmation dialog when focus moves.
  if (e.repeat && (e.metaKey || e.ctrlKey) && (e.key === 'Enter' || (e.altKey && e.code === 'KeyE'))) {
    e.preventDefault()
    e.stopPropagation()
    return
  }
  if (
    e.isComposing ||
    get().signingOut ||
    get().modal ||
    get().menu ||
    get().prompt ||
    document.querySelector('.backdrop') ||
    !get().info
  )
    return
  const m = e.ctrlKey || e.metaKey,
    k = e.key.toLowerCase(),
    t = activeTab()
  const inSidebar = e.target instanceof Element && !!e.target.closest('.sidebar')
  if (k === 'f12' && e.target instanceof Element && e.target.closest('.grid-scroll, .detail-fields')) {
    e.preventDefault()
    return
  }
  // The grid and its inspector are siblings. Route Find to the visible value
  // or record without moving focus into an unrelated SQL editor.
  if (m && k === 'f' && !e.altKey && !e.shiftKey && e.target instanceof Element) {
    if (e.target.closest('.grid-find, .grid-find-excerpt, .grid-scroll .editing')) return
    const workspace = e.target.closest('.grid-workspace')
    if (e.target.closest('.grid-scroll') && workspace?.parentElement?.querySelector('.grid-find')) return
    const find = workspace?.querySelector<HTMLElement>('[data-inspector-find]')
    if (find) {
      e.preventDefault()
      e.stopPropagation()
      if (find instanceof HTMLInputElement) {
        find.focus()
        find.select()
      } else find.click()
      return
    }
    if (e.target.closest('.grid-scroll')) return
  }
  const tree = e.target instanceof Element ? e.target.closest<HTMLElement>('.tree-group') : null
  if (tree && (k === 'f5' || k === 'f12' || (e.altKey && k === 'f7'))) {
    // The focused branch owns these actions even if a different query
    // is active. Prevent browser refresh / devtools without stopping React.
    e.preventDefault()
    return
  }
  const inOtherField =
    e.target instanceof Element && !!e.target.closest('input,textarea,select,.cm-panels,.grid-inspector')
  // The window listener runs in capture phase, before the tree's key handler.
  // Never execute the active editor while navigating another source or field.
  const canRunHere = !inSidebar && !inOtherField
  let fn: (() => unknown) | undefined
  if (m && k === 'k') fn = palette
  else if (m && k === 'n') fn = newConn
  else if (m && k === 't') fn = e.shiftKey ? reopenTab : () => openSql()
  else if (m && e.shiftKey && k === 'o')
    fn = () => {
      const branch =
        tree && e.target instanceof Element ? e.target.closest<HTMLElement>('[data-search-profile]') : null
      const profile =
        branch?.dataset.searchProfile ??
        tree?.dataset.source ??
        (inSidebar ? get().connection : (t?.profile ?? get().connection))
      if (
        !isNonSql(profileBy(profile)?.engine) &&
        (get().catalogs[profile] || get().sourceTrees[sourceId(profile)])
      )
        openModal({ kind: 'objectSearch', profile })
    }
  else if (m && k === 'o') fn = importScript
  else if (m && k === 'b') fn = toggleSide
  else if (m && k === ',') fn = () => openModal({ kind: 'settings' })
  else if (m && k === 'w' && t) fn = () => closeTab(t.id)
  else if (e.altKey && k === 'f7') fn = showUsages
  else if (k === 'f1') fn = () => openModal({ kind: 'help' })
  else if (k === 'f5') fn = () => (t?.kind === 'table' ? reloadTable(t) : refresh(t?.profile))
  else if (
    m &&
    (['pause', 'cancel'].includes(k) || (e.metaKey && e.code === 'Period')) &&
    t &&
    get().jobs[t.profile]
  )
    fn = () => cancel(t.profile)
  else if (
    t?.kind === 'table' &&
    t.section === 'rows' &&
    m &&
    (k === 'z' || k === 'y') &&
    !(e.target instanceof HTMLElement && e.target.closest('input,select,textarea,[contenteditable]'))
  ) {
    fn = () => undoGrid(t, k === 'y' || e.shiftKey ? 'redo' : 'undo')
  } else if (t?.kind === 'sql') {
    if (m && k === 's') fn = () => saveScript(t, e.shiftKey)
    else if (canRunHere && m && k === 'enter') fn = () => runQuery(e.shiftKey ? 'all' : 'current')
    else if (canRunHere && m && e.altKey && (k === 'e' || e.code === 'KeyE')) fn = () => runQuery('explain')
    else if ((m && e.altKey && (k === 'l' || e.code === 'KeyL')) || (e.shiftKey && e.altKey && k === 'f'))
      fn = formatSql
    else if (k === 'f12') fn = jumpToTable
    else if (m && k === 'f' && editor.current) fn = () => openSearchPanel(editor.current!)
  }
  if (fn) {
    e.preventDefault()
    e.stopPropagation()
    try {
      Promise.resolve(fn()).catch(report)
    } catch (err) {
      report(err)
    }
  }
}
