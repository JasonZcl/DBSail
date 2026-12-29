import type { Snapshot } from '../shared/results'
import { startupTheme } from './appearance'
import { tr } from '../shared/i18n'
import type { SearchSelection } from '../shared/explore'
import type { MongoSelection } from '../shared/mongo'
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
  | { kind: 'connection'; p?: Profile; engine?: Profile['engine'] }
  | { kind: 'catalogTools'; profile: string; tool: 'search' | 'dictionary'; table?: string }
  | { kind: 'manageConnections'; profile?: string }
  | { kind: 'sibling'; profile: string }
  | { kind: 'settings' | 'help' | 'palette' | 'about' | 'shortcuts' }
  | { kind: 'builder'; profile: string; table?: string }
  | { kind: 'compare'; profile: string }
  | { kind: 'match'; profile: string; table?: string }
  | { kind: 'designer'; profile: string; table?: string }
  | { kind: 'templates'; tab: string }
  | { kind: 'script'; tab: string; saveAs?: boolean }
  | {
      kind: 'export'
      schema?: string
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
  auth?: boolean
  tip?: string
  profiles: Profile[]
  connection: string
  catalogs: Record<string, Catalog>
  tx: Record<string, boolean>
  jobs: Record<string, { start: number; action: string; tab?: string }>
  history: HistoryEntry[]
  snapshots: Snapshot[]
  templates: SqlTemplate[]
  library: Script[]
  favorites: string[]
  pane: Pane
  hideSide: boolean
  focused?: { profile: string; table: string }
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
  tx: {},
  jobs: {},
  history: [],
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
export const profileBy = (id: string) => get().profiles.find((p) => p.id === id)
export const tableBy = (id: string, name: string) => get().catalogs[id]?.tables.find((t) => t.name === name)
export const sqlTab = (profile: string, title: string, sql = '', script?: Script): ScriptTab => ({
  kind: 'sql',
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
    if (typeof t.autoTitle === 'number') return tr('查询 ') + t.autoTitle + '.sql'
  }
  return t.title
}
export const tabWithChanges = (t: Tab) =>
  t.kind === 'table' ? Object.keys(t.edits).length > 0 : t.kind === 'sql' && t.sql !== t.saved
export function patchTab(id: string, patch: Partial<ScriptTab> | Partial<TableTab> | Partial<ERTab>) {
  set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? ({ ...t, ...patch } as Tab) : t)) }))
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
  new Promise<string | undefined>((resolve) => set({ menu: undefined, prompt: { ...opts, resolve } }))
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
  storeItem('favorites', favorites)
}
export const favKey = (id: string, table: string) => JSON.stringify([id, table])
