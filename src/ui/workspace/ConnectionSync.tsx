import { useEffect, useState } from 'react'
import { CloudOff } from 'lucide-react'
import { tr } from '../../shared/i18n'
import { DEMO_ID, isNonSql, type ProfileUpdate, type Profile } from '../../shared/model'
import { sourceId, rebaseTarget } from '../../shared/connections/connectionScope'
import { call, message, native, replaceVersions, sourceVersion } from '../api'
import {
  get,
  set,
  mapFavorites,
  markDisconnected,
  persistFavorites,
  tabWithChanges,
  toast,
  type Tab,
} from '../state'
import { saveWorkspace, retryCollections } from '../workbench'
import { Button } from '../primitives'

function blocked() {
  const s = get()
  return !s.info || s.signingOut || s.prompt || s.menu || (s.modal && s.modal.kind !== 'webService')
}
function apply(update: ProfileUpdate) {
  const { profiles, versions } = update
  if (!profiles || !versions) return ''
  const s = get()
  const targets = new Map(profiles.map((p) => [p.id, p]))
  const previous = new Map(s.profiles.map((p) => [p.id, p]))
  const resetSession = !!update.sessionId && update.sessionId !== s.info?.sessionId
  const changed = new Set(
    s.profiles
      .filter(
        (p) => resetSession || (!p.demo && (!targets.has(p.id) || versions[p.id] !== sourceVersion(p.id))),
      )
      .map((p) => p.id),
  )
  const affected = (key: string) => changed.has(sourceId(key))
  if (s.tabs.some((t) => affected(t.profile) && t.kind === 'table' && tabWithChanges(t)))
    return tr('其他窗口修改了连接。请先导出或撤销表格中的待提交更改，随后将自动同步。')
  if (Object.keys(s.jobs).some(affected) || s.tabs.some((t) => t.kind === 'sql' && t.switchingTo))
    return tr('正在等待当前操作结束后同步连接。')
  function move(id: string) {
    const root = sourceId(id)
    const old = previous.get(root),
      next = targets.get(root)
    return old && next && affected(id) ? rebaseTarget(old, next, id) : id
  }
  // Preserve text even when a source was removed. Detached tabs cannot run
  // against a fallback database before the user deliberately selects a target.
  const retain = (t: Tab): Tab[] => {
    if (!affected(t.profile)) return [t]
    if (t.kind !== 'sql') return []
    const p = targets.get(sourceId(t.profile))
    const old = previous.get(sourceId(t.profile))!
    const detached = !!t.detached || !p || isNonSql(p.engine) || destinationChanged(old, p)
    return [
      {
        ...t,
        detached,
        profile: detached ? DEMO_ID : move(t.profile),
        result: undefined,
        resultIndex: 0,
        time: undefined,
        errorPos: undefined,
      },
    ]
  }
  const tabs = s.tabs.flatMap(retain)
  const current = tabs.find((t) => t.id === s.active) ?? tabs[0]
  const connection = targets.has(sourceId(s.connection)) ? move(s.connection) : (current?.profile ?? DEMO_ID)
  replaceVersions(versions, resetSession)
  for (const id of changed) markDisconnected(id, true)
  set({
    profiles,
    ...(s.info
      ? {
          info: {
            ...s.info,
            profiles,
            revision: update.revision,
            sessionId: update.sessionId,
            membership: update.membership,
          },
        }
      : {}),
    ...(changed.size
      ? {
          tabs,
          active: current?.id ?? '',
          connection,
          recent: s.recent.flatMap(retain),
          focused: s.focused && affected(s.focused.profile) ? undefined : s.focused,
          favorites: mapFavorites(s.favorites, move),
        }
      : {}),
  })
  if (changed.size) {
    saveWorkspace()
    persistFavorites()
    void retryCollections(true)
    toast(tr('连接已同步。受影响的会话已断开，SQL 草稿已保留。'), 'info')
  }
  return ''
}
function destinationChanged(a: Profile, b: Profile) {
  return (
    a.binding !== b.binding ||
    a.engine !== b.engine ||
    a.host !== b.host ||
    a.port !== b.port ||
    a.user !== b.user ||
    a.file !== b.file ||
    a.env !== b.env ||
    a.authDatabase !== b.authDatabase ||
    JSON.stringify(a.ssh) !== JSON.stringify(b.ssh)
  )
}
export function ConnectionSync() {
  const [notice, warn] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true,
      loading = false
    let revision = get().info?.revision ?? ''
    async function poll() {
      if (loading || blocked() || (!native && document.visibilityState === 'hidden')) return
      const prior = get().profiles
      loading = true
      try {
        const update = await call('syncProfiles', { revision, sessionId: get().info?.sessionId })
        if (!active || blocked() || get().profiles !== prior) return
        const pending = apply(update)
        warn(pending)
        if (!pending) revision = update.revision
      } catch (e) {
        if (active) warn(message(e))
      } finally {
        loading = false
      }
    }
    const timer = setInterval(poll, 2000)
    window.addEventListener('focus', poll)
    document.addEventListener('visibilitychange', poll)
    if (attempt) void poll()
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('focus', poll)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [attempt])
  return notice ? (
    <div role="status" className="storage-banner">
      <CloudOff size={16} />
      <span className="grow">{notice}</span>
      <Button small onClick={() => retry((n) => n + 1)}>
        {tr('重试')}
      </Button>
    </div>
  ) : null
}
