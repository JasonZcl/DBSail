import { objectScope } from '../shared/sql/statements'
import { sourceId, rebaseTarget, targetLabel } from '../shared/connections/connectionScope'
import { mergeSourceTree } from './catalog/catalogTree'
import { tr } from '../shared/i18n'
import { productionTarget, productionNotice } from '../shared/connections/production'
import { call, message, native, logout, readFile, RequestError, safeParse, uid, download } from './api'
import {
  activeTab,
  ask,
  defaults,
  dismiss,
  get,
  loadPrefs,
  mapFavorites,
  markDisconnected,
  invalidatePages,
  persistFavorites,
  savedKey,
  sessionKey,
  ns,
  openModal,
  patchTab,
  profileBy,
  report,
  set,
  sqlTab,
  storeItem,
  tabTitle,
  tabWithChanges,
  toast,
  type ScriptTab,
  type State,
  type Tab,
  type TableSection,
  type TableTab,
} from './state'
import {
  DEMO_ID,
  isNonSql,
  canSwitchDatabase,
  isSearch,
  MAX_SQL,
  type Browse,
  type Catalog,
  type Change,
  type Credentials,
  type Profile,
  type ParamValue,
  type Script,
  type TxOp,
} from '../shared/model'
import { nextEdits, stepEdits, type Edits } from './grid/edit/gridEdits'
import { sampleQuery } from '../shared/demo'
import {
  currentStatement,
  isRead,
  tableName,
  limitSelect,
  splitSql,
  warning,
  requiresReview,
} from '../shared/sql/statements'
import { editor } from './query/editorBridge'

export { invalidatePages } from './state'
type Draft = {
  binding?: string
  detached?: boolean
  autoTitle?: ScriptTab['autoTitle']
  pinned?: boolean
  title: string
  profile: string
  sql: string
  saved?: string
  scriptId?: string
}
type Workspace = { drafts: Draft[]; active: number }
export function saveWorkspace() {
  const { prefs, info, tabs, active } = get()
  if (!info || !prefs.restore || info.mode === 'team') return
  const queries = tabs.filter((t): t is ScriptTab => t.kind === 'sql' && !t.temporary)
  const drafts = queries.map((t) => ({
    profile: savedKey(t.profile),
    detached: t.detached,
    binding: profileBy(t.profile)?.binding,
    title: tabTitle(t),
    autoTitle: t.autoTitle,
    sql: t.sql,
    scriptId: t.script?.id,
    pinned: t.pinned,
    saved: t.saved === t.sql ? undefined : t.saved,
  }))
  return storeItem('workspace', { drafts, active: queries.findIndex((t) => t.id === active) })
}
async function loadCollections() {
  const storageWarnings: State['storageWarnings'] = {}
  const failed = (collection: keyof State['storageWarnings']) => (e: unknown) => {
    // Only isolate an unreadable local collection. Authentication and
    // transport failures still prevent opening an incomplete session.
    if (!(e instanceof RequestError) || e.code !== 'WORKSPACE_FILE') throw e
    storageWarnings[collection] = message(e)
    return []
  }
  const [history, library, templates] = await Promise.all([
    call('history').catch(failed('history')),
    call('library').catch(failed('library')),
    call('templates').catch(failed('templates')),
  ])
  return { history, library, templates, storageWarnings }
}
export async function retryCollections(quiet = false) {
  try {
    const next = await loadCollections()
    set(next)
    if (!quiet && !Object.keys(next.storageWarnings).length) toast(tr('工作区文件已重新加载'))
  } catch (e) {
    report(e)
  }
}
export function openDataDirectory() {
  return native?.action('open-data-directory').catch(report)
}
let booting = false
export async function boot() {
  if (booting) return
  booting = true
  try {
    set({ auth: false, startupError: undefined })
    const info = await call('init')
    const collections = await loadCollections()
    const { library } = collections
    set({ info, profiles: info.profiles, ...collections })
    const pref = loadPrefs()
    const cached =
      pref.restore && info.mode !== 'team' ? safeParse<Workspace | null>(ns('workspace'), null) : null
    const restored = (Array.isArray(cached?.drafts) ? cached.drafts : [])
      .filter(
        (d) => d && typeof d.title === 'string' && typeof d.sql === 'string' && typeof d.profile === 'string',
      )
      .map((d) => ({
        ...sqlTab(
          profileBy(d.profile) ? sessionKey(d.profile) : DEMO_ID,
          d.title,
          d.sql,
          library.find((s) => s.id === d.scriptId),
        ),
        autoTitle: d.autoTitle,
        detached: !!d.detached || !profileBy(d.profile) || d.binding !== profileBy(d.profile)?.binding,
        saved: typeof d.saved === 'string' ? d.saved : d.sql,
        pinned: !!d.pinned,
      }))
    const demo = sqlTab(DEMO_ID, tr('订单查询.sql'), sampleQuery)
    demo.autoTitle = 'demo'
    const initial = !!restored?.length
    const tabs: Tab[] = initial ? restored! : [demo, tableTab(DEMO_ID, 'orders', 'rows')]
    const active = tabs[cached?.active ?? 0] ?? tabs[0]
    set({
      prefs: pref,
      favorites: mapFavorites(safeParse(ns('favorites'), []), (id) => sessionKey(id)),
      tabs,
      active: active.id,
      connection: active.profile,
      focused: active.profile === DEMO_ID ? { profile: DEMO_ID, table: 'orders' } : undefined,
    })
    // No external connection and no saved user SQL runs automatically on launch.
    if (!initial || tabs.some((t) => t.profile === DEMO_ID)) {
      await connect(DEMO_ID, false)
      const tab = activeTab()
      if (
        tab?.kind === 'sql' &&
        tab.profile === DEMO_ID &&
        !tab.detached &&
        tab.sql === sampleQuery &&
        get().catalogs[DEMO_ID]
      )
        await runQuery('all', true)
    }
  } catch (e) {
    const signIn = e instanceof RequestError && (e.code === 'AUTH' || e.code === 'AUTH_REQUIRED')
    set({ auth: signIn, startupError: signIn && e.code === 'AUTH_REQUIRED' ? undefined : message(e) })
  } finally {
    booting = false
  }
}
function exitWarnings(written?: boolean) {
  const s = get()
  const effects: string[] = []
  if (written === false) effects.push(tr('本地空间不足，草稿保存失败。请先将 SQL 另存为文件。'))
  else if (
    (!s.prefs.restore || s.info?.mode === 'team') &&
    s.tabs.some((t) => t.kind === 'sql' && tabWithChanges(t))
  )
    effects.push(tr('未保存的 SQL 草稿会丢失。'))
  if (
    s.prefs.restore &&
    s.info?.mode !== 'team' &&
    s.tabs.some((t) => t.kind === 'sql' && t.temporary && tabWithChanges(t))
  )
    effects.push(tr('临时查询中未保存的 SQL 会丢失。'))
  if (s.tabs.some((t) => t.kind === 'table' && tabWithChanges(t)))
    effects.push(tr('表格中暂存的更改会丢失。'))
  if (Object.values(s.tx).some(Boolean)) effects.push(tr('未提交的事务将回滚。'))
  if (Object.keys(s.jobs).length) effects.push(tr('正在执行的操作会中断，已生效的更改请在重新连接后核对。'))
  return effects
}
export async function requestClose() {
  if (get().prompt || get().signingOut) return
  const effects = exitWarnings(saveWorkspace())
  if (native) {
    const status = await native.web('status').catch(() => undefined)
    if (status?.running && (status.busy || status.transactions))
      effects.push(tr('关闭本机浏览器服务会中断任务并回滚浏览器中尚未提交的事务。'))
    if (get().prompt || get().signingOut) return
  }
  if (
    effects.length &&
    !(await ask({
      title: native ? tr('退出 DBSail？') : tr('退出登录？'),
      description: effects.join(''),
      accept: native ? tr('退出') : tr('确认退出'),
      danger: true,
    }))
  )
    return
  if (native) return native.action('quit')
  // Confirm before invalidating the session. Do not present a second
  // beforeunload dialog once the user has deliberately signed out.
  set({ signingOut: true, snapshots: [], templates: [] })
  await logout()
}
export function hasRisk() {
  return exitWarnings().length > 0
}
const belongs = (key: string, id: string) => key === id || sourceId(key) === id
function requireRollback(id: string) {
  const catalog = get().catalogs[id]
  if (catalog && !catalog.needsRollback)
    set((s) => ({ catalogs: { ...s.catalogs, [id]: { ...catalog, needsRollback: true } } }))
}
export async function job<T>(id: string, action: string, fn: () => Promise<T>, tab?: string) {
  if (get().jobs[id]) throw new Error(tr('当前连接正在执行操作，请稍候'))
  set((s) => ({ jobs: { ...s.jobs, [id]: { action, start: Date.now(), tab } } }))
  try {
    return await fn()
  } catch (e) {
    if (e instanceof RequestError && e.code === 'DISCONNECTED') {
      const lost = e.connection ?? id
      markDisconnected(lost)
    }
    if (e instanceof RequestError && e.code === 'SOURCE_CHANGED' && e.connection)
      markDisconnected(e.connection, true)
    if (e instanceof RequestError && e.code === 'TX_FAILED') requireRollback(id)
    if (e instanceof RequestError && e.connection && (e.code === 'TX_BUSY' || e.code === 'TX_CHANGED')) {
      markDisconnected(e.connection)
    }
    throw e
  } finally {
    set((s) => {
      const jobs = { ...s.jobs }
      delete jobs[id]
      return { jobs }
    })
  }
}
function setCatalog(id: string, catalog: Catalog) {
  const old = get().catalogs[id]
  if (old && JSON.stringify(old.tables) !== JSON.stringify(catalog.tables)) invalidatePages(id)
  const source = profileBy(sourceId(id))
  set((s) => ({
    sourceTrees:
      source && catalog.directory
        ? mergeSourceTree(s.sourceTrees, source, catalog.database, catalog.directory, catalog)
        : s.sourceTrees,
    catalogs: { ...s.catalogs, [id]: catalog },
    tx: { ...s.tx, [id]: !!catalog.transaction },
    refreshTick: s.refreshTick + 1,
  }))
}
const connecting = new Map<string, Promise<Catalog | undefined>>()
export async function connect(id: string, select = true, password?: string) {
  if (select) set({ connection: id, pane: 'objects' })
  if (get().catalogs[id]) return get().catalogs[id]
  if (connecting.has(id)) return connecting.get(id)
  const parent = id !== sourceId(id) ? connecting.get(sourceId(id)) : undefined
  const promise = (async () => {
    try {
      if (parent && !(await parent)) return
      let result: Catalog
      let sshSecret: string | undefined
      let resume: string | undefined
      const asked = new Set<string>()
      while (true) {
        try {
          result = await job(id, tr('连接中'), () => call('connect', { id, password, sshSecret, resume }))
          break
        } catch (e) {
          if (select && !resume && e instanceof RequestError && e.code === 'TX_BUSY' && e.resume) {
            if (
              !(await ask({
                title: tr('接管手动事务？'),
                description:
                  (profileBy(id)?.name ?? tr('当前连接')) +
                  tr(
                    ' 在同一账号的其他页面中有未提交的事务。接管会保留已有修改，原页面将无法继续操作该事务。请先核对数据，再提交或回滚。',
                  ),
                accept: tr('接管事务'),
                danger: true,
              }))
            )
              return
            resume = e.resume
            continue
          }
          if (
            !(e instanceof RequestError) ||
            !e.code ||
            !['PASSWORD', 'SSH_PASSWORD'].includes(e.code) ||
            asked.has(e.code)
          )
            throw e
          asked.add(e.code)
          const ssh = e.code === 'SSH_PASSWORD' ? profileBy(id)?.ssh : undefined
          const sshAuth = e.code === 'SSH_PASSWORD' ? (ssh?.auth ?? profileBy(id)?.managedSSH) : undefined
          const credential = await ask({
            title: sshAuth
              ? sshAuth === 'key'
                ? tr('输入 SSH 私钥口令')
                : tr('输入 SSH 密码')
              : tr('输入连接密码'),
            description: ssh ? ssh.user + '@' + ssh.host + ' · ' + profileBy(id)?.name : profileBy(id)?.name,
            password: true,
            placeholder: tr('仅在本次会话中使用'),
            accept: tr('连接'),
          })
          if (credential === undefined) return
          if (sshAuth) sshSecret = credential
          else password = credential
        }
      }
      setCatalog(id, result)
      if (result.needsRollback) toast(tr('该事务已出错，请先回滚。'), 'error')
      else if (resume) toast(tr('已接管手动事务，请先核对未提交的修改。'), 'info')
      return result
    } catch (e) {
      report(e)
    }
  })()
  connecting.set(id, promise)
  try {
    return await promise
  } finally {
    connecting.delete(id)
  }
}
export async function refresh(id = get().connection, quiet = false) {
  try {
    if (!get().catalogs[id]) return await connect(id)
    const cat = await job(id, tr('读取结构'), () => call('catalog', { id }))
    setCatalog(id, cat)
    if (!quiet)
      toast(
        profileBy(id)?.engine === 'redis'
          ? tr('键列表已刷新')
          : profileBy(id)?.engine === 'mongodb'
            ? tr('集合列表已刷新')
            : isSearch(profileBy(id)?.engine)
              ? tr('索引列表已刷新')
              : profileBy(id)?.engine === 'prometheus'
                ? tr('指标列表已刷新')
                : profileBy(id)?.engine === 'neo4j'
                  ? tr('图结构已刷新')
                  : tr('数据库结构已刷新'),
      )
    return cat
  } catch (e) {
    report(e)
  }
}
export async function saveProfile(args: Credentials) {
  const id = args.profile.id
  if (
    id &&
    (Object.keys(get().tx).some((key) => belongs(key, id) && get().tx[key]) ||
      get().tabs.some((t) => belongs(t.profile, id) && t.kind === 'table' && tabWithChanges(t)))
  )
    throw new Error(tr('请先处理该连接的待提交变更'))
  const p = await call('save', args)
  await showProfile(p, id)
}
export async function showProfile(p: Profile, id = '') {
  const old = id ? profileBy(id) : undefined
  const newDestination = !!old && old.binding !== p.binding
  const changed =
    !!old &&
    old.engine === p.engine &&
    canSwitchDatabase(p.engine) &&
    (old.database !== p.database || old.schema !== p.schema)
  const move = (key: string) => (old && changed ? rebaseTarget(old, p, key) : key)
  if (id) markDisconnected(id, true)
  set((s) => ({
    profiles: id ? s.profiles.map((x) => (x.id === id ? p : x)) : [...s.profiles, p],
    tabs: s.tabs
      .filter((t) => !belongs(t.profile, id) || t.kind === 'sql')
      .map((t) =>
        belongs(t.profile, id)
          ? {
              ...t,
              profile: newDestination ? DEMO_ID : move(t.profile),
              ...(newDestination ? { detached: true } : {}),
              switchingTo: undefined,
              result: undefined,
              resultIndex: 0,
              time: undefined,
              errorPos: undefined,
            }
          : t,
      ),
    recent: newDestination
      ? s.recent.flatMap((t): Tab[] =>
          !belongs(t.profile, id)
            ? [t]
            : t.kind === 'sql'
              ? [{ ...t, profile: DEMO_ID, detached: true }]
              : [],
        )
      : changed
        ? s.recent.map((t) => ({ ...t, profile: move(t.profile) }))
        : s.recent,
    favorites: changed ? mapFavorites(s.favorites, move) : s.favorites,
    focused: s.focused && belongs(s.focused.profile, id) ? undefined : s.focused,
    connection: p.id,
    pane: 'objects',
    hideSide: false,
  }))
  if (changed || newDestination) {
    persistFavorites()
    saveWorkspace()
    try {
      const [history, library] = await Promise.all([call('history'), call('library')])
      set({ history, library })
    } catch (e) {
      report(e)
    }
  }
  // Choose the tab synchronously. Finishing a background connection must
  // never override a more recent tab selection.
  const sql = !isNonSql(p.engine)
  if (sql && activeTab()?.profile !== p.id) openSql('', p.id)
  const opening = get().active
  dismiss()
  if (await connect(p.id, false)) {
    if (!sql && get().active === opening && activeTab()?.profile !== p.id) openInspector(p.id)
    toast(tr('已连接到 ') + p.name)
  } else if (!activeTab() && !sql) openSql('', p.id)
}
export async function disconnect(id: string, remove = false) {
  const activeTransaction = Object.keys(get().tx).some((key) => belongs(key, id) && get().tx[key])
  if (remove && activeTransaction) return toast(tr('请先提交或回滚此连接的事务，再移除连接。'), 'info')
  const risky =
    activeTransaction ||
    Object.keys(get().jobs).some((key) => belongs(key, id)) ||
    get().tabs.some((t) => belongs(t.profile, id) && tabWithChanges(t) && (remove || t.kind === 'table'))
  if (
    (remove || risky) &&
    !(await ask({
      title: remove ? tr('移除连接？') : tr('断开连接？'),
      danger: true,
      accept: remove ? tr('移除') : tr('断开'),
      description:
        (remove
          ? native || get().info?.linked
            ? tr('将移除连接配置和本窗口相关标签。使用同步模式的另一端也会移除此连接，数据库文件将保留。')
            : tr('移除本地连接配置和相关标签，数据库文件将保留。')
          : '') + (risky ? tr('未提交的事务将回滚，未保存的更改将丢失。') : ''),
    }))
  )
    return
  try {
    await call(remove ? 'remove' : 'disconnect', { id })
    markDisconnected(id, true)
    const tabs = get().tabs.filter((t) => !belongs(t.profile, id) || (!remove && t.kind === 'sql'))
    set((s) => ({
      recent: remove ? s.recent.filter((t) => !belongs(t.profile, id)) : s.recent,
      focused: s.focused && belongs(s.focused.profile, id) ? undefined : s.focused,
      profiles: remove ? s.profiles.filter((p) => p.id !== id) : s.profiles,
      tabs,
      connection: remove && belongs(s.connection, id) ? DEMO_ID : s.connection,
    }))
    if (!activeTab()) activate(tabs[0]?.id ?? '')
    toast(remove ? tr('已移除连接') : tr('已断开连接'))
  } catch (e) {
    report(e)
  }
}
export async function resetDemo() {
  if (
    !(await ask({
      title: tr('重置示例库？'),
      description: tr('示例库会恢复为初始数据，原文件会在工作区留存一份备份。未提交的修改将丢失。'),
      danger: true,
      accept: tr('重置'),
    }))
  )
    return
  try {
    const cat = await job(DEMO_ID, tr('重置示例库'), () => call('resetDemo'))
    setCatalog(DEMO_ID, cat)
    set((s) => ({
      tx: { ...s.tx, [DEMO_ID]: false },
      tabs: s.tabs.filter((t) => t.profile !== DEMO_ID || t.kind === 'sql'),
    }))
    dismiss()
    openSql(sampleQuery, DEMO_ID, tr('订单查询.sql'))
    await runQuery('all', true)
    toast(tr('示例数据库已重置'))
  } catch (e) {
    report(e)
  }
}
let openRequest = 0
export function activate(id: string) {
  openRequest++
  const tab = get().tabs.find((t) => t.id === id)
  set({
    active: id,
    connection: tab?.profile ?? get().connection,
    focused: tab?.profile === get().focused?.profile ? get().focused : undefined,
    mode: 'split',
    menu: undefined,
    line: 1,
    column: 1,
    selection: 0,
  })
  if (tab?.kind === 'table') {
    set({ focused: { profile: tab.profile, table: tab.table } })
  }
}
export function addTab(tab: Tab) {
  set((s) => ({ tabs: [...s.tabs, tab] }))
  activate(tab.id)
}
export function pinTab(id: string) {
  set((s) => {
    const tab = s.tabs.find((t) => t.id === id)
    if (!tab) return s
    const others = s.tabs.filter((t) => t.id !== id)
    const index = others.filter((t) => t.pinned).length
    others.splice(index, 0, { ...tab, pinned: !tab.pinned })
    return { tabs: others }
  })
}
export function moveTab(id: string, destination: string) {
  set((s) => {
    const tabs = [...s.tabs]
    const start = tabs.findIndex((t) => t.id === id),
      end = tabs.findIndex((t) => t.id === destination)
    if (start < 0 || end < 0 || start === end || !!tabs[start].pinned !== !!tabs[end].pinned) return s
    tabs.splice(end, 0, tabs.splice(start, 1)[0])
    return { tabs }
  })
}
function reopenable(t: Tab): Tab {
  if (t.kind === 'table')
    return { ...t, edits: {}, undo: [], redo: [], page: undefined, error: undefined, ddl: undefined }
  if (t.kind === 'sql')
    return {
      ...t,
      switchingTo: undefined,
      result: undefined,
      resultIndex: 0,
      show: 'data',
      time: undefined,
      errorPos: undefined,
    }
  return t
}
export function closeTab(id: string, force = false) {
  const tab = get().tabs.find((t) => t.id === id)
  if (tab) return closeTabs([tab], force)
}
export async function closeOthers(except?: string) {
  const targets = get().tabs.filter((t) => !t.pinned && t.id !== except)
  if (targets.length) await closeTabs(targets)
}
async function closeTabs(targets: Tab[], force = false) {
  const s = get(),
    ids = new Set(targets.map((t) => t.id))
  const changed = targets.filter(tabWithChanges)
  const working = targets.some((t) => s.jobs[t.profile]?.tab === t.id)
  if (
    !force &&
    (changed.length || working) &&
    !(await ask({
      title:
        targets.length > 1
          ? tr('关闭 ') + targets.length + tr(' 个标签？')
          : tr('关闭「{0}」？', tabTitle(targets[0])),
      description: [
        changed.some((t) => t.kind === 'table') ? tr('已暂存的表格修改将丢失。') : '',
        changed.some((t) => t.kind === 'sql' && !t.temporary)
          ? tr('包含未保存的 SQL，关闭后仅能在本次会话中恢复。')
          : '',
        changed.some((t) => t.kind === 'sql' && t.temporary)
          ? tr('临时查询关闭后无法恢复，未保存的 SQL 会丢失。')
          : '',
        working ? tr('关闭标签不会停止正在执行的查询。') : '',
      ].join(''),
      danger: true,
      accept: changed.length ? tr('放弃并关闭') : tr('关闭'),
    }))
  )
    return
  const live = get()
  const list = live.tabs.filter((t) => ids.has(t.id))
  if (!list.length) return
  const active = live.active
  const oldIndex = live.tabs.findIndex((t) => t.id === active)
  const remaining = live.tabs.filter((t) => !ids.has(t.id))
  const recent = force
    ? live.recent
    : [
        ...list
          .filter((t) => t.kind !== 'sql' || !t.temporary)
          .map(reopenable)
          .filter((t) => t.id !== active)
          .reverse(),
        ...live.recent,
      ]
  if (!force && ids.has(active)) {
    const current = list.find((t) => t.id === active)
    if (current && (current.kind !== 'sql' || !current.temporary)) recent.unshift(reopenable(current))
  }
  set({ tabs: remaining, recent: recent.slice(0, 20) })
  for (const t of list) editor.states.delete(t.id)
  if (ids.has(active)) activate(remaining[Math.min(oldIndex, remaining.length - 1)]?.id || '')
  saveWorkspace()
}
export async function reopenTab() {
  const tab = get().recent.find((t) => profileBy(t.profile))
  if (!tab) return toast(tr('本次会话没有可恢复的标签'), 'info')
  if (tab.kind !== 'sql' && !(await connect(tab.profile, false))) return
  if (tab.kind === 'table' && !get().catalogs[tab.profile]?.tables.some((t) => t.name === tab.table))
    return toast(tr('这张表已不存在，请刷新数据库结构。'), 'error')
  if (!get().recent.includes(tab)) return
  const next = { ...tab, id: uid(), pinned: false }
  if (
    next.kind === 'sql' &&
    next.script &&
    get().tabs.some((t) => t.kind === 'sql' && t.script?.id === next.script?.id)
  ) {
    next.script = undefined
    next.saved = ''
  }
  set((s) => ({ recent: s.recent.filter((t) => t !== tab) }))
  addTab(next)
  if (tab.pinned) pinTab(next.id)
}
export function openInspector(profile: string) {
  const p = profileBy(profile)
  if (!p || !isNonSql(p.engine)) return
  const previous = get().tabs.find((t) => t.kind === p.engine && t.profile === profile)
  if (previous) activate(previous.id)
  else
    addTab({
      kind: p.engine,
      id: uid(),
      profile,
      title:
        p.engine === 'prometheus'
          ? p.name + ' · PromQL'
          : (profileBy(sourceId(profile))?.name ?? p.name) +
            (p.engine === 'redis' ? ' · DB ' : ' · ') +
            p.database,
    })
}
export function openTemporary(profile = activeTab()?.profile ?? get().connection) {
  if (isNonSql(profileBy(profile)?.engine)) return
  openSql('', profile, undefined, undefined, 'manual')
}
export function openSql(
  sql = '',
  profile = get().connection,
  title?: string,
  script?: Script,
  temporary?: ScriptTab['temporary'],
) {
  profile = sessionKey(profile)
  if (isNonSql(profileBy(profile)?.engine)) {
    if (!sql && !script && !title) return openInspector(profile)
    profile = DEMO_ID
  }
  const previous = script && get().tabs.find((t) => t.kind === 'sql' && t.script?.id === script.id)
  if (previous) {
    activate(previous.id)
    patchTab(previous.id, { reveal: 'focus' })
    return
  }
  const count = get().tabs.filter((t) => t.kind === 'sql').length + 1
  const query = sqlTab(profile, title || tr('查询 ') + count + '.sql', sql, script)
  query.temporary ??= temporary
  if (query.temporary && !script && sql) query.saved = ''
  query.reveal = 'focus'
  if (!title && !script) query.autoTitle = count
  addTab(query)
}
export async function openStoredSql(
  sql: string,
  profile: string | undefined,
  title: string,
  script?: Script,
) {
  if (!profile || profileBy(profile)) return openSql(sql, profile ?? get().connection, title, script)
  // Removing a connection does not remove its SQL. Never bind that SQL to an
  // unrelated active database or overwrite the old script without consent.
  const current = profileBy(activeTab()?.profile ?? get().connection)
  const destination = current && !isNonSql(current.engine) ? current : profileBy(DEMO_ID)!
  if (
    await ask({
      title: tr('原数据源已移除'),
      description: tr(
        '将 SQL 作为新草稿打开到「{0}」？不会自动执行，也不会修改原脚本。',
        targetLabel(destination),
      ),
      accept: tr('打开为草稿'),
    })
  )
    openSql(sql, destination.id, title)
}
export async function openConnectedQuery(id: string) {
  const request = ++openRequest
  if ((await connect(id, false)) && request === openRequest) openSql('', id)
}
export const tableTab = (profile: string, table: string, section: TableSection): TableTab => ({
  kind: 'table',
  id: uid(),
  profile,
  title: table,
  table,
  section,
  edits: {},
  browse: { table, filters: [], search: '', offset: 0, size: get().prefs.pageSize || defaults.pageSize },
})
export async function openTable(
  profile: string,
  table: string,
  section: TableSection = 'rows',
  extra?: Partial<Browse>,
  focusColumn?: string,
) {
  const request = ++openRequest
  if (!(await connect(profile, false)) || request !== openRequest) return
  const matches = (t: Tab): t is TableTab => t.kind === 'table' && t.profile === profile && t.table === table
  const current = activeTab()
  // A repeated field request should refocus even when the tab and name
  // stay the same. Prefer the active filtered copy of the table.
  const columnFocus = focusColumn === undefined ? undefined : { name: focusColumn, request }
  const prev = columnFocus && current && matches(current) ? current : get().tabs.find(matches)
  if (prev && !extra) {
    patchTab(prev.id, { section, columnFocus, error: undefined })
    activate(prev.id)
  } else {
    const next = tableTab(profile, table, section)
    next.columnFocus = columnFocus
    if (extra) next.browse = { ...next.browse, ...extra }
    addTab(next)
  }
}
export function openER(profile = get().connection, focus?: string) {
  if (isNonSql(profileBy(profile)?.engine)) return openInspector(profile)
  const prev = get().tabs.find((t) => t.kind === 'erd' && t.profile === profile)
  if (prev) {
    patchTab(prev.id, { focus })
    activate(prev.id)
  } else addTab({ kind: 'erd', id: uid(), profile, title: tr('关系图'), focus })
  if (!get().catalogs[profile]) void connect(profile, false)
}
export async function reloadTable(tab: TableTab) {
  const catalog = await refresh(tab.profile, true)
  const current = get().tabs.find((t) => t.id === tab.id)
  if (!catalog || current?.kind !== 'table') return
  patchTab(current.id, { error: undefined, ddl: undefined })
  if (current.section !== 'rows') toast(tr('对象信息已刷新'))
  // The pane loads an empty page when a missing object recovers. Reload
  // retained data explicitly, keeping the existing discard-edits prompt.
  else if (
    current.page &&
    catalog.tables.some((x) => x.name === current.table && !x.columnError && x.materialized !== 'unpopulated')
  )
    await loadTable(current)
}
export async function loadTable(tab: TableTab, options: Partial<Browse> = {}, discard = false) {
  if (
    !discard &&
    tabWithChanges(tab) &&
    !(await ask({
      title: tr('放弃未提交的更改？'),
      description: tr('刷新、筛选或翻页会重新加载数据。'),
      danger: true,
      accept: tr('放弃并继续'),
    }))
  )
    return
  const spec = { ...tab.browse, ...options }
  if (!(await connect(tab.profile, false))) return
  const id = tab.profile
  try {
    await job(
      id,
      tr('读取数据'),
      async () => {
        // Publish the page before releasing the connection. Otherwise the pane
        // sees an idle connection with no page and issues a second browse.
        try {
          let page = await call('browse', { id, ...spec })
          while (spec.offset > 0 && spec.offset >= page.count) {
            spec.offset = Math.max(0, Math.ceil(page.count / spec.size) - 1) * spec.size
            page = await call('browse', { id, ...spec })
          }
          patchTab(tab.id, {
            page,
            browse: spec,
            ...(tab.columnFocus?.row !== undefined ? { columnFocus: undefined } : {}),
            edits: {},
            undo: [],
            redo: [],
            error: undefined,
          })
        } catch (error) {
          patchTab(tab.id, { error: message(error) })
          throw error
        }
      },
      tab.id,
    )
  } catch (e) {
    report(e)
  }
}
export function stage(tab: TableTab, index: number, change?: Change) {
  return stageMany(tab, (current) => {
    const edits = { ...current }
    if (change) edits[index] = change
    else delete edits[index]
    return edits
  })
}
export function stageMany(tab: TableTab, apply: (edits: Edits) => Edits) {
  const current = get().tabs.find((t) => t.id === tab.id)
  if (current?.kind !== 'table' || get().jobs[current.profile] || current.page !== tab.page) return false
  try {
    const next = nextEdits(current, apply(current.edits))
    if (next) patchTab(tab.id, next)
    return !!next
  } catch (error) {
    report(error)
    return false
  }
}
export function undoGrid(tab: TableTab, dir: 'undo' | 'redo') {
  const current = get().tabs.find((t) => t.id === tab.id)
  if (current?.kind !== 'table' || get().jobs[current.profile] || current.page !== tab.page) return
  const next = stepEdits(current, dir)
  if (next) patchTab(tab.id, next)
}
export async function switchSource(tab: ScriptTab, id: string) {
  if (tab.profile === id && !tab.detached) return
  const allowed = (switchingTo?: string) => {
    const current = get().tabs.find((t) => t.id === tab.id)
    if (current?.kind !== 'sql' || current.profile !== tab.profile || current.switchingTo !== switchingTo)
      return false
    if (get().jobs[tab.profile]) {
      toast(tr('当前连接正在执行操作，请稍候'), 'info')
      return false
    }
    if (get().tx[tab.profile]) {
      toast(tr('请先提交或回滚当前事务。'), 'info')
      return false
    }
    return true
  }
  if (!allowed()) return
  // While a new connection is opening the previous target is still live.
  // Never send a shortcut or a menu command to it during the handoff.
  patchTab(tab.id, { switchingTo: id })
  try {
    if (!(await connect(id, false)) || !allowed(id)) return
    patchTab(tab.id, {
      profile: id,
      detached: false,
      result: undefined,
      resultIndex: 0,
      time: undefined,
      errorPos: undefined,
    })
    if (get().active === tab.id) set({ connection: id, pane: 'objects', focused: undefined })
  } finally {
    const current = get().tabs.find((t) => t.id === tab.id)
    if (current?.kind === 'sql' && current.switchingTo === id) patchTab(tab.id, { switchingTo: undefined })
  }
}
export async function runQuery(
  mode: 'current' | 'all' | 'explain' = 'current',
  demo = false,
  previous?: string,
) {
  const tab = activeTab()
  if (!tab || tab.kind !== 'sql' || (get().jobs[tab.profile] && !connecting.has(tab.profile))) return
  if (tab.detached) return toast(tr('原连接已变更或移除，请重新选择查询连接。'), 'info')
  if (tab.switchingTo) return toast(tr('正在切换查询目标，本次 SQL 未执行。'), 'info')
  const p = profileBy(tab.profile)
  if (!p) return
  const view = editor.tab === tab.id ? editor.current : undefined
  if (!previous && mode !== 'all' && view && view.state.selection.ranges.length > 1)
    return toast(tr('当前有多个选区，请保留一个选区后执行'), 'info')
  const text = view?.state.doc.toString() ?? tab.sql
  const sel = view?.state.selection.main
  const pos = sel?.head ?? 0
  const current = currentStatement(text, pos, p.engine)
  const selected = sel && !sel.empty
  const sql =
    previous ?? (mode === 'all' ? text : selected ? text.slice(sel.from, sel.to) : (current?.sql ?? ''))
  const offset = mode === 'all' ? 0 : selected ? sel.from : (current?.from ?? 0)
  const statements = splitSql(sql, p.engine)
  if (!statements.length) return toast(tr('请输入或选择要执行的 SQL'), 'info')
  if (p.readOnly && statements.some((s) => !isRead(s))) return toast(tr('此连接为只读，仅支持查询'), 'error')
  const risk = statements.map((s) => warning(s, p.env === 'prod')).find(Boolean)
  const review = !!(
    risk &&
    mode !== 'explain' &&
    p.env === 'prod' &&
    get().info?.membership?.managed &&
    statements.some(requiresReview)
  )
  if (review && tab.temporary) return toast(tr('临时查询不会送审。请在普通标签中检查并提交 SQL。'), 'info')
  if (
    mode !== 'explain' &&
    risk &&
    !(await ask({
      title: review ? tr('确认生产 SQL 审批或执行？') : tr('确认执行 SQL？'),
      production: productionNotice(p),
      description:
        targetLabel(p) +
        ' · ' +
        risk +
        (review
          ? '\n' +
            tr('未获批时会发送完整 SQL 给审核员，参数仅显示名称。已获批时将执行一次。请先检查敏感内容。')
          : ''),
      code: sql,
      danger: true,
      accept: review ? tr('送审或执行已批准的 SQL') : tr('确认执行'),
    }))
  )
    return
  const names = [...new Set(statements.flatMap((s) => s.params.map((p) => p.name)))]
  if (names.length > 100 || names.some((n) => n.length > 80))
    return toast(tr('最多绑定 100 个参数，名称不超过 80 个字符'), 'error')
  let parameters: ParamValue[] | undefined
  if (names.length) {
    parameters = await new Promise<ParamValue[] | undefined>((resolve) =>
      openModal({ kind: 'parameters', names, resolve, label: targetLabel(p) }),
    )
    if (!parameters) return
  }
  if (!(await connect(p.id, false))) return
  // The tab can be closed or retargeted while waiting for credentials.
  const currentTab = activeTab()
  if (
    currentTab?.kind !== 'sql' ||
    currentTab.id !== tab.id ||
    currentTab.profile !== p.id ||
    currentTab.switchingTo ||
    get().jobs[p.id]
  )
    return
  if (!previous && currentTab.sql !== text) return toast(tr('等待连接期间 SQL 已修改，本次未执行。'), 'info')
  const { prefs } = get()
  const record = !demo && prefs.keepHistory && !currentTab.temporary && !get().storageWarnings.history
  try {
    patchTab(tab.id, { errorPos: undefined })
    const reply = await job(
      p.id,
      tr('执行查询'),
      () =>
        call('execute', {
          id: p.id,
          sql,
          parameters,
          approved: !!risk,
          requestReview: review,
          confirmedTarget: risk && mode !== 'explain' ? productionTarget(p) : undefined,
          explain: mode === 'explain',
          maxRows: prefs.rowLimit,
          timeout: prefs.timeout,
          history: record,
        }),
      tab.id,
    )
    if (get().tx[p.id] !== reply.transaction) set((s) => ({ tx: { ...s.tx, [p.id]: reply.transaction } }))
    const failed = reply.results.findIndex((r) => r.error)
    if (reply.transaction && failed >= 0) requireRollback(p.id)
    const idx =
      failed >= 0
        ? failed
        : Math.max(
            0,
            reply.results.findIndex((r) => r.fields.length),
          )
    patchTab(tab.id, {
      result: reply.results,
      resultIndex: idx,
      show:
        failed >= 0 || !reply.results[idx]?.fields.length
          ? 'log'
          : reply.results[idx].explained
            ? 'plan'
            : 'data',
      time: Date.now(),
      errorPos: failed >= 0 ? offset + (reply.results[failed].position ?? 0) : undefined,
    })
    if (get().active === tab.id && get().mode === 'editor') set({ mode: 'split' })
    if (
      mode !== 'explain' &&
      statements.some(
        (s, i) => reply.results[i] && !reply.results[i].error && (!isRead(s) || s.words[0] === 'WITH'),
      )
    )
      invalidatePages(p.id)
    if (reply.schemaChanged) await refresh(p.id, true)
    if (record)
      void call('history')
        .then((history) => set({ history }))
        .catch(report)
  } catch (e) {
    if (e instanceof RequestError && e.code === 'APPROVAL_PENDING') {
      openModal({ kind: 'team', page: 'reviews' })
      toast(e.message, 'info')
      return
    }
    patchTab(tab.id, {
      result: [{ sql, rows: [], fields: [], affected: 0, duration: 0, more: false, error: message(e) }],
      show: 'log',
      resultIndex: 0,
    })
    report(e)
  }
}
export async function transaction(id: string, action: TxOp) {
  const p = profileBy(id)
  if (!p) return
  if (
    action === 'commit' &&
    p.env === 'prod' &&
    !(await ask({
      title: tr('提交生产环境的当前事务？'),
      description: targetLabel(p) + ' · ' + tr('提交后，当前事务的变更将生效，无法再回滚。'),
      accept: tr('提交事务'),
      production: productionNotice(p),
      danger: true,
    }))
  )
    return
  if (
    action === 'rollback' &&
    !(await ask({
      title: tr('回滚当前事务？'),
      description: targetLabel(p) + ' · ' + tr('将撤销当前事务内所有未提交的变更。'),
      accept: tr('回滚'),
      danger: true,
    }))
  )
    return
  try {
    const value = await job(id, tr('处理事务'), () =>
      call('transaction', {
        id,
        action,
        confirmedTarget: action === 'commit' ? productionTarget(p) : undefined,
      }),
    )
    set((s) => ({ tx: { ...s.tx, [id]: value } }))
    toast(
      action === 'begin' ? tr('已开启手动事务') : action === 'commit' ? tr('事务已提交') : tr('事务已回滚'),
    )
    if (!value) {
      await refresh(id, true)
      invalidatePages(id)
    }
  } catch (e) {
    report(e)
  }
}
export const cancel = (id: string) => call('cancel', { id }).catch(report)
export async function saveScript(tab: ScriptTab, saveAs = false) {
  if (tab.switchingTo) return toast(tr('正在切换查询目标，请稍候。'), 'info')
  if (!tab.sql.trim()) return toast(tr('请输入 SQL 后再保存'), 'info')
  if (
    tab.temporary &&
    !(await ask({
      title: tr('将临时查询保存到脚本库？'),
      description:
        tab.script?.shared && !saveAs
          ? tr('保存后，其他成员可以查看完整 SQL。请先删除密码和敏感数据。')
          : tr('保存的脚本会保留完整 SQL。请先删除密码和敏感数据。'),
      danger: true,
      accept: tr('继续保存'),
    }))
  )
    return
  if (!saveAs && tab.script && tab.script.owner === get().info?.user) {
    try {
      const saved = await call('saveScript', {
        ...tab.script,
        sql: tab.sql,
        profileId: savedKey(tab.profile),
      })
      patchTab(tab.id, { script: saved, saved: tab.sql })
      set({ library: await call('library') })
      toast(tr('脚本已保存'))
    } catch (e) {
      report(e)
    }
  } else openModal({ kind: 'script', tab: tab.id, saveAs })
}
export async function importScript() {
  try {
    const file = await readFile('.sql,.txt')
    if (!file) return
    if (file.size > MAX_SQL) throw new Error(tr('SQL 文件超过 1 MB，请拆分后再打开'))
    openSql(await file.text(), get().connection, file.name)
  } catch (e) {
    report(e)
  }
}
export function downloadScript(t: ScriptTab) {
  download(t.sql, tabTitle(t).replace(/\.sql$/i, '') + '.sql')
}
export function selectFrom(profile: string, table: string) {
  const p = profileBy(profile)!
  openSql(
    limitSelect(
      p.engine,
      'SELECT *\nFROM ' + tableName(p.engine, table, objectScope(p, get().catalogs[p.id])),
      100,
      '\n',
    ) + ';',
    profile,
    table + '.sql',
  )
}
