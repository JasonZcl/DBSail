import type { SqlScope } from '../shared/sql/statements'
import type { ProductionNotice } from '../shared/connections/production'
import { containsCredentials } from '../shared/sql/queryPrivacy'
import { sourceId, resolveTarget, storedTarget, liveTarget } from '../shared/connections/connectionScope'
import type { SourceTree } from './catalog/catalogTree'
import type { TableLayout } from './grid/gridColumns'
import type { Snapshot } from '../shared/sql/results'
import { startupTheme } from './appearance'
import { tr } from '../shared/i18n'
import type { SearchSelection } from '../shared/explore/types'
import type { MongoSelection } from '../shared/explore/mongo'
import { create } from 'zustand'
import type { LucideIcon } from 'lucide-react'
import type {
  InspectorEngine,
  Browse,
  Catalog,
  Change,
  Field,
  HistoryEntry,
  Info,
  Page,
  Profile,
  QueryResult,
  Script,
  SqlTemplate,
  Cell,
} from '../shared/model'
import { DEMO_ID } from '../shared/model'
import { message, safeParse, uid } from './api'

export type Pane = 'objects' | 'history' | 'library' | 'favorites'
export type TableSection = 'rows' | 'columns' | 'indexes' | 'relations' | 'ddl'
export interface ScriptTab {
  detached?: boolean
  temporary?: 'manual' | 'credentials'
  reveal?: 'focus' | { from: number; to: number }
  switchingTo?: string
  autoTitle?: 'demo' | number
  pinned?: boolean
  kind: 'sql'
  id: string
  profile: string
  title: string
  sql: string
  saved?: string
  script?: Script
  result?: QueryResult[]
  resultIndex: number
  show: 'data' | 'log' | 'chart' | 'plan' | 'group' | 'diff' | 'snapshots'
  time?: number
  errorPos?: number
}
export interface TableTab {
  pinned?: boolean
  kind: 'table'
  id: string
  profile: string
  title: string
  table: string
  columnFocus?: { name: string; row?: number; request?: number }
  columnLayout?: TableLayout
  browse: Browse
  page?: Page
  section: TableSection
  ddl?: string
  edits: Record<number, Change>
  undo?: Record<number, Change>[]
  redo?: Record<number, Change>[]
  error?: string
}
export interface ERTab {
  pinned?: boolean
  kind: 'erd'
  id: string
  profile: string
  title: string
  focus?: string
}
export interface InspectorTab {
  kind: InspectorEngine
  id: string
  profile: string
  title: string
  pinned?: boolean
}
export type Tab = ScriptTab | TableTab | ERTab | InspectorTab
export type Modal =
  | { kind: 'dashboard'; shares?: boolean }
  | {
      kind: 'report'
      grid: import('../shared/model').Grid
      title: string
      share: boolean
      preset?: { metric: number; label: number; note: string }
      chart?: import('../shared/workspace').ReportChart
    }
  | { kind: 'team'; page?: 'reviews' | 'sources' | 'accounts' | 'audit' }
  | { kind: 'webService' }
  | { kind: 'connection'; p?: Profile; engine?: Profile['engine'] }
  | { kind: 'tableUsages'; profile: string; table: string }
  | { kind: 'objectSearch'; profile: string; initial?: string; scope?: 'current' | `db:${string}` }
  | { kind: 'catalogTools'; profile: string; tool: 'search' | 'dictionary'; table?: string }
  | { kind: 'manageConnections'; profile?: string }
  | { kind: 'sibling'; profile: string; tab?: string; database?: string; schema?: string; manual?: boolean }
  | { kind: 'visibility'; profile: string; database?: string }
  | { kind: 'sessions'; profile: string }
  | { kind: 'settings' | 'help' | 'palette' | 'about' | 'shortcuts' }
  | { kind: 'builder'; profile: string; table?: string }
  | { kind: 'compare'; profile: string }
  | { kind: 'match'; profile: string; table?: string }
  | { kind: 'designer'; profile: string; table?: string }
  | { kind: 'templates'; tab: string }
  | { kind: 'script'; tab: string; saveAs?: boolean }
  | {
      kind: 'export'
      schema?: SqlScope
      fields: Field[]
      rows: Cell[][]
      name: string
      profile: string
      source?: Browse
      selection?: boolean
      count?: number
    }
  | { kind: 'indexExport'; profile: string; query: SearchSelection; expected: number }
  | { kind: 'mongoExport'; profile: string; query: MongoSelection; expected: number }
  | { kind: 'backup'; profile: string }
  | { kind: 'import' | 'transfer'; profile: string; table?: string; sourceView?: Browse }
  | {
      kind: 'parameters'
      names: string[]
      label: string
      resolve: (values: { name: string; value: Cell }[] | undefined) => void
    }
  | { kind: 'value'; value: Cell; title: string }
export type MenuEntry = {
  text: string
  icon?: LucideIcon
  key?: string
  run?: () => unknown
  danger?: boolean
  disabled?: boolean
  checked?: boolean
} | null
export interface Popup {
  x: number
  y: number
  items: MenuEntry[]
  align?: 'right' | 'left'
}
interface Prompt {
  production?: ProductionNotice
  title: string
  description?: string
  code?: string
  danger?: boolean
  accept?: string
  placeholder?: string
  password?: boolean
  resolve: (v: string | undefined) => void
}
export interface Prefs {
  theme: 'light' | 'dark' | 'system'
  fontSize: number
  density: 'standard' | 'compact'
  wrap: boolean
  rowLimit: number
  pageSize: number
  timeout: number
  keepHistory: boolean
  restore: boolean
  width: number
  split: number
  detailHeight: number
  minimap: boolean
}
export const defaults: Prefs = {
  theme: 'system',
  fontSize: 15,
  density: 'standard',
  wrap: false,
  rowLimit: 1000,
  pageSize: 100,
  timeout: 60,
  keepHistory: true,
  restore: true,
  width: 256,
  split: 42,
  detailHeight: 220,
  minimap: true,
}
export interface State {
  info?: Info
  signingOut?: boolean
  startupError?: string
  storageWarnings: Partial<Record<'history' | 'library' | 'templates', string>>
  auth?: boolean
  tip?: string
  profiles: Profile[]
  connection: string
  catalogs: Record<string, Catalog>
  sourceTrees: Record<string, SourceTree>
  tx: Record<string, boolean>
  jobs: Record<string, { start: number; action: string; tab?: string }>
  history: HistoryEntry[]
  snapshots: Snapshot[]
  templates: SqlTemplate[]
  library: Script[]
  favorites: string[]
  pane: Pane
  hideSide: boolean
  focused?: { profile: string; table: string; deferPreview?: boolean }
  refreshTick: number
  tabs: Tab[]
  recent: Tab[]
  active: string
  prefs: Prefs
  mode: 'split' | 'editor' | 'result'
  modal?: Modal
  menu?: Popup
  prompt?: Prompt
  toast?: { text: string; tone: 'ok' | 'error' | 'info'; key: string }
  line: number
  column: number
  selection: number
}
export const useApp = create<State>(() => ({
  profiles: [],
  connection: DEMO_ID,
  catalogs: {},
  sourceTrees: {},
  tx: {},
  jobs: {},
  history: [],
  storageWarnings: {},
  snapshots: [],
  templates: [],
  library: [],
  favorites: [],
  pane: 'objects',
  hideSide: false,
  refreshTick: 0,
  tabs: [],
  recent: [],
  active: '',
  prefs: { ...defaults, theme: startupTheme },
  mode: 'split',
  line: 1,
  column: 1,
  selection: 0,
}))
export const get = useApp.getState
export const set = useApp.setState
export const activeTab = (s: State = get()) => s.tabs.find((t) => t.id === s.active)
export function profileBy(id: string, s: State = get()) {
  if (typeof id !== 'string') return
  const root = sourceId(id)
  const profile = s.profiles.find((p) => p.id === root)
  return profile && resolveTarget(profile, id)
}
export function sessionKey(id: string, s: State = get()) {
  const p = profileBy(sourceId(id), s)
  return p ? liveTarget(p, id) : id
}
export function savedKey(id: string, s: State = get()) {
  const p = profileBy(id, s)
  return p ? storedTarget(p) : id
}
export function catalogBy(id: string, s: State = get()) {
  if (s.catalogs[id]) return s.catalogs[id]
  const target = profileBy(id, s)
  if (target) return s.sourceTrees[sourceId(id)]?.branches.get(target.database)?.catalogs.get(target.schema)
}
export const tableBy = (id: string, name: string) => get().catalogs[id]?.tables.find((t) => t.name === name)
export const sqlTab = (profile: string, title: string, sql = '', script?: Script): ScriptTab => ({
  kind: 'sql',
  temporary: containsCredentials(sql, profileBy(profile)?.engine ?? 'sqlite') ? 'credentials' : undefined,
  id: uid(),
  profile,
  title,
  sql,
  saved: sql,
  script,
  resultIndex: 0,
  show: 'data',
})
// Only generated names follow the interface language. Imported filenames,
// saved scripts and database objects must never be translated by value.
export function tabTitle(t: Tab) {
  if (t.kind === 'erd') return tr('关系图')
  if (t.kind === 'sql' && !t.script) {
    if (t.autoTitle === 'demo' && t.profile === DEMO_ID) return tr('订单查询.sql')
    if (typeof t.autoTitle === 'number')
      return (t.temporary ? tr('临时查询 ') : tr('查询 ')) + t.autoTitle + '.sql'
  }
  return t.title
}
export const tabWithChanges = (t: Tab) =>
  t.kind === 'table' ? Object.keys(t.edits).length > 0 : t.kind === 'sql' && t.sql !== t.saved
export function patchTab(id: string, patch: Partial<ScriptTab> | Partial<TableTab> | Partial<ERTab>) {
  set((s) => ({
    tabs: s.tabs.map((t) => {
      if (t.id !== id) return t
      const next = { ...t, ...patch } as Tab
      if (
        next.kind === 'sql' &&
        !next.temporary &&
        'sql' in patch &&
        containsCredentials(next.sql, profileBy(next.profile, s)?.engine ?? 'sqlite')
      )
        next.temporary = 'credentials'
      return next
    }),
  }))
}
export const ns = (suffix: string) => 'sail.' + (get().info?.namespace || '') + '.' + suffix
export function storeItem(key: string, value: unknown) {
  try {
    localStorage.setItem(ns(key), JSON.stringify(value))
    return true
  } catch {
    toast(tr('本地存储空间不足，无法保存偏好或草稿'), 'error')
    return false
  }
}
export function prefs(update: Partial<Prefs>) {
  const next = { ...get().prefs, ...update }
  if (!next.restore) localStorage.removeItem(ns('workspace'))
  set({ prefs: next })
  storeItem('preferences', next)
}
export function loadPrefs() {
  return { ...defaults, theme: get().prefs.theme, ...safeParse<Partial<Prefs>>(ns('preferences'), {}) }
}
export function openModal(modal: Modal) {
  if (modal.kind === 'connection' && get().info?.membership?.role === 'viewer')
    return toast(tr('当前角色无权执行此操作。'), 'info')
  set({ modal, menu: undefined, toast: undefined })
}
export function dismiss() {
  set({ modal: undefined, menu: undefined })
}
export function popup(el: HTMLElement, items: MenuEntry[], align: Popup['align'] = 'left') {
  const rect = el.getBoundingClientRect()
  set({ menu: { items, x: align === 'right' ? rect.right : rect.left, y: rect.bottom + 5, align } })
}
export function context(
  e: { preventDefault(): void; clientX: number; clientY: number; stopPropagation(): void },
  items: MenuEntry[],
) {
  e.preventDefault()
  e.stopPropagation()
  set({ menu: { items, x: e.clientX, y: e.clientY } })
}
export const ask = (opts: Omit<Prompt, 'resolve'>) =>
  new Promise<string | undefined>((resolve) => {
    // Never replace an active confirmation or reuse its input for another action.
    if (get().prompt) return resolve(undefined)
    set({ menu: undefined, prompt: { ...opts, resolve } })
  })
export function respond(val?: string) {
  const p = get().prompt
  set({ prompt: undefined })
  p?.resolve(val)
}
export function toast(text: string, tone: 'ok' | 'error' | 'info' = 'ok') {
  const key = uid()
  set({ toast: { text, tone, key } })
  setTimeout(
    () => {
      if (get().toast?.key === key) set({ toast: undefined })
    },
    tone === 'error' ? 6800 : 2700,
  )
}
export function report(err: unknown) {
  toast(message(err), 'error')
}
export async function copyText(text: string, ok = tr('已复制到剪贴板')) {
  try {
    await navigator.clipboard.writeText(text)
    toast(ok)
  } catch {
    openModal({ kind: 'value', value: text, title: tr('请选择并复制内容') })
  }
}
export function toggleFavorite(id: string, table: string) {
  const key = favKey(id, table)
  const f = get().favorites
  const favorites = f.includes(key) ? f.filter((k) => k !== key) : [...f, key]
  set({ favorites })
  persistFavorites()
}
export function persistFavorites() {
  storeItem(
    'favorites',
    mapFavorites(get().favorites, (id) => savedKey(id)),
  )
}
export const favKey = (id: string, table: string) => JSON.stringify([id, table])
export function mapFavorites(value: unknown, transform: (id: string) => string) {
  const favorites = new Set<string>()
  if (Array.isArray(value))
    for (const key of value) {
      try {
        const ref: unknown = JSON.parse(key)
        if (
          Array.isArray(ref) &&
          ref.length === 2 &&
          typeof ref[0] === 'string' &&
          typeof ref[1] === 'string'
        )
          favorites.add(favKey(transform(ref[0]), ref[1]))
      } catch {
        /* Skip a malformed entry without losing the other favorites. */
      }
    }
  return [...favorites]
}

export function markDisconnected(id: string, all = false) {
  set((s) => {
    const catalogs = { ...s.catalogs },
      tx = { ...s.tx },
      sourceTrees = { ...s.sourceTrees }
    for (const key of new Set([id, ...Object.keys(catalogs), ...Object.keys(tx)])) {
      if (key !== id && !(all && sourceId(key) === id)) continue
      delete catalogs[key]
      delete tx[key]
    }
    const root = sourceId(id)
    if (!Object.keys(catalogs).some((key) => sourceId(key) === root)) delete sourceTrees[root]
    return { catalogs, tx, sourceTrees }
  })
  if (!all) invalidatePages(id)
}
export function invalidatePages(profile: string, only?: string, except?: string) {
  set((s) => ({
    tabs: s.tabs.map((t) =>
      t.kind === 'table' &&
      t.profile === profile &&
      t.id !== except &&
      (!only || only === t.table) &&
      !tabWithChanges(t)
        ? { ...t, page: undefined, ddl: undefined, error: undefined }
        : t,
    ),
  }))
}
