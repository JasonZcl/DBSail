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
  FilePlus2,
  FolderOpen,
  Globe,
  GitCompareArrows,
  ListChecks,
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
  loadTable,
  openER,
  openSql,
  refresh,
  requestClose,
  runQuery,
  saveScript,
} from './workbench'
import { formatSql, jumpToTable } from './SqlEditor'
import { editor } from './editorBridge'
import { backupTitle, hasNativeDump } from '../shared/backup'
import { isFileEngine, isNonSql } from '../shared/model'
import { native } from './api'
import { changePane } from './Navigator'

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
    id = s.connection,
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
    文件: [
      { text: '新建连接…', key: 'Ctrl N', icon: Database, run: newConn },
      {
        text: redis ? '打开键浏览器' : mongo ? '打开文档浏览器' : '新建查询',
        key: 'Ctrl T',
        icon: FilePlus2,
        run: () => openSql(),
      },
      { text: '打开 SQL 文件…', key: 'Ctrl O', icon: FolderOpen, run: importScript },
      null,
      { text: '保存脚本…', key: 'Ctrl S', icon: Save, disabled: !sql, run: () => sql && saveScript(sql) },
      { text: '另存为…', key: 'Ctrl Shift S', disabled: !sql, run: () => sql && saveScript(sql, true) },
      { text: '下载 SQL 文件', icon: Download, disabled: !sql, run: () => sql && downloadScript(sql) },
      null,
      { text: t?.pinned ? '取消固定' : '固定标签', disabled: !t, run: () => t && pinTab(t.id) },
      { text: '关闭标签', key: 'Ctrl W', icon: X, disabled: !t, run: () => t && closeTab(t.id) },
      { text: '恢复关闭的标签', key: 'Ctrl Shift T', disabled: !s.recent.length, run: reopenTab },
      native
        ? { text: '浏览器工作区', icon: Globe, run: () => native?.action('open-web') }
        : { text: '退出登录', run: requestClose },
    ],
    编辑: [
      {
        text: '撤销',
        key: 'Ctrl Z',
        icon: Undo2,
        disabled: grid ? !grid.undo?.length : !view,
        run: () => (grid ? undoGrid(grid, 'undo') : view && undo(view)),
      },
      {
        text: '重做',
        key: 'Ctrl Y',
        icon: Redo2,
        disabled: grid ? !grid.redo?.length : !view,
        run: () => (grid ? undoGrid(grid, 'redo') : view && redo(view)),
      },
      { text: '全选', key: 'Ctrl A', disabled: !view, run: () => view && selectAll(view) },
      null,
      {
        text: '查找和替换',
        key: 'Ctrl F',
        icon: Search,
        disabled: !view,
        run: () => view && openSearchPanel(view),
      },
      {
        text: '切换注释',
        key: 'Ctrl /',
        icon: Code,
        disabled: !view,
        run: () => view && toggleComment(view),
      },
      { text: '格式化 SQL', key: 'Ctrl Alt L', icon: AlignLeft, disabled: !view, run: formatSql },
      { text: '跳转到表结构', key: 'F12', icon: Table2, disabled: !view, run: jumpToTable },
    ],
    查询: [
      {
        text: '可视化查询…',
        icon: ListChecks,
        disabled: !s.catalogs[id]?.tables.length,
        run: () => openModal({ kind: 'builder', profile: id, table: tabTable }),
      },
      { text: '运行当前或选中语句', key: 'Ctrl Enter', icon: Play, disabled: !sql, run: () => runQuery() },
      {
        text: '运行全部 SQL',
        key: 'Ctrl Shift Enter',
        icon: FileCode2,
        disabled: !sql,
        run: () => runQuery('all'),
      },
      {
        text: '解释执行计划',
        key: 'Ctrl Alt E',
        icon: ListTree,
        disabled: !sql,
        run: () => runQuery('explain'),
      },
      {
        text: '停止执行',
        icon: Square,
        disabled: !t || !s.jobs[t.profile],
        run: () => t && cancel(t.profile),
      },
      null,
      { text: '查询历史', icon: History, run: () => changePane('history') },
      { text: '脚本库', icon: BookOpen, run: () => changePane('library') },
    ],
    数据库: [
      { text: '新建连接…', icon: Database, run: newConn },
      {
        text: p?.engine === 'oracle' ? '打开其他架构…' : '打开其他数据库…',
        icon: Database,
        disabled: !p || isFileEngine(p.engine) || !s.catalogs[id] || !!s.jobs[id],
        run: () => openModal({ kind: 'sibling', profile: id }),
      },
      {
        text: redis ? '刷新键列表' : mongo ? '刷新集合列表' : '刷新数据库结构',
        key: 'F5',
        icon: RefreshCw,
        run: () => refresh(),
      },
      {
        text: '新建表…',
        icon: Table2,
        disabled: !canEdit,
        run: () => openModal({ kind: 'designer', profile: id }),
      },
      { text: '数据库关系图', icon: Network, disabled: nonSql, run: () => openER(id) },
      null,
      {
        text: '从文件导入数据…',
        icon: Upload,
        disabled: !canEdit,
        run: () => openModal({ kind: 'import', profile: id, table: tabTable }),
      },
      {
        text: '数据库结构比对…',
        disabled: nonSql,
        icon: GitCompareArrows,
        run: () => openModal({ kind: 'compare', profile: id }),
      },
      {
        text: '表数据比对…',
        disabled: nonSql,
        icon: Table2,
        run: () => openModal({ kind: 'match', profile: id, table: tabTable }),
      },
      {
        text: '跨库数据传输…',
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
        text: p ? backupTitle(p.engine) + '…' : '备份数据库…',
        icon: HardDriveDownload,
        disabled:
          !p ||
          (!isFileEngine(p.engine) && !(native && hasNativeDump(p.engine))) ||
          (p.engine !== 'duckdb' && !s.catalogs[id]),
        run: () => openModal({ kind: 'backup', profile: id }),
      },
    ],
    视图: [
      { text: '全局搜索', key: 'Ctrl K', icon: Command, run: palette },
      { text: '切换侧边栏', key: 'Ctrl B', icon: PanelLeft, run: toggleSide },
      { text: '编辑器自动换行', checked: s.prefs.wrap, run: () => prefs({ wrap: !s.prefs.wrap }) },
      { text: dark ? '切换浅色主题' : '切换深色主题', icon: dark ? Sun : Moon, run: toggleTheme },
      null,
      { text: '偏好设置', key: 'Ctrl ,', icon: Settings2, run: () => openModal({ kind: 'settings' }) },
    ],
    帮助: [
      { text: '使用帮助', key: 'F1', icon: CircleHelp, run: () => openModal({ kind: 'help' }) },
      { text: '快捷键', icon: Keyboard, run: () => openModal({ kind: 'shortcuts' }) },
      null,
      { text: '关于 DBSail', run: () => openModal({ kind: 'about' }) },
    ],
  }
}
export function handleKeys(e: KeyboardEvent) {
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
  let fn: (() => unknown) | undefined
  if (m && k === 'k') fn = palette
  else if (m && k === 'n') fn = newConn
  else if (m && k === 't') fn = e.shiftKey ? reopenTab : () => openSql()
  else if (m && k === 'o') fn = importScript
  else if (m && k === 'b') fn = toggleSide
  else if (m && k === ',') fn = () => openModal({ kind: 'settings' })
  else if (m && k === 'w' && t) fn = () => closeTab(t.id)
  else if (k === 'f1') fn = () => openModal({ kind: 'help' })
  else if (k === 'f5') fn = () => (t?.kind === 'table' ? loadTable(t) : refresh())
  else if (m && ['pause', 'cancel'].includes(k) && t) fn = () => cancel(t.profile)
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
    else if (m && k === 'enter') fn = () => runQuery(e.shiftKey ? 'all' : 'current')
    else if (m && e.altKey && k === 'e') fn = () => runQuery('explain')
    else if ((m && e.altKey && k === 'l') || (e.shiftKey && e.altKey && k === 'f')) fn = formatSql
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
