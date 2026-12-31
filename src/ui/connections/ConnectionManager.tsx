import { sourceId } from '../../shared/connections/connectionScope'
import { tr } from '../../shared/i18n'
import { useState } from 'react'
import { Check, Download, FolderCog, Pin, PinOff, Search, Upload } from 'lucide-react'
import { engineNames, environments, type Profile } from '../../shared/model'
import {
  packConnections,
  unpackConnections,
  portable,
  profileKey,
  type PortableProfile,
} from '../../shared/connections/portable'
import { Button, cx, Empty, EngineIcon, IconButton, Modal } from '../primitives'
import { call, download, readFile, message } from '../api'
import { dismiss, report, set, toast, useApp } from '../state'
import './connections.css'

export async function organize(p: Profile, settings: Pick<Profile, 'pinned' | 'group'>) {
  const profile = await call('organize', { id: p.id, ...settings })
  set((s) => ({ profiles: s.profiles.map((x) => (x.id === p.id ? profile : x)) }))
}
export function pinProfile(p: Profile) {
  return organize(p, { pinned: !p.pinned }).catch(report)
}
function GroupEntry({ p, groups }: { p: Profile; groups: string[] }) {
  const [text, change] = useState(p.group || ''),
    [busy, lock] = useState(false)
  async function commit() {
    if (busy) return
    lock(true)
    try {
      await organize(p, { group: text.trim() })
      change(text.trim())
      toast(tr('已更新分组，连接保持不变'))
    } catch (e) {
      report(e)
    } finally {
      lock(false)
    }
  }
  return (
    <div className="organize-group">
      <input
        aria-label={tr('分组 · ') + p.name}
        maxLength={48}
        disabled={busy}
        list={'known-groups-' + p.id}
        placeholder={tr('未分组')}
        value={text}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void commit()
          }
        }}
      />
      <datalist id={'known-groups-' + p.id}>
        {groups.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
      <IconButton
        small
        icon={Check}
        title={tr('保存分组 · ') + p.name}
        disabled={busy || text.trim() === (p.group || '')}
        onClick={commit}
      />
    </div>
  )
}
export function ConnectionManager({ selected: current }: { selected?: string }) {
  const access = useApp((s) => s.info?.membership)
  const selected = current && sourceId(current)
  const profiles = useApp((s) => s.profiles).filter((p) => !p.demo)
  const cats = useApp((s) => s.catalogs)
  const trees = useApp((s) => s.sourceTrees)
  const [term, filter] = useState(''),
    [marked, mark] = useState<string[]>([]),
    [error, fail] = useState('')
  const [preview, reveal] = useState<{ file: string; items: PortableProfile[] }>()
  const [busy, lock] = useState(false)
  const groups = [...new Set(profiles.map((x) => x.group || '').filter(Boolean))]
  const visible = profiles.filter((p) =>
    [p.name, p.group, engineNames[p.engine], p.host, p.database, environments[p.env]]
      .join(' ')
      .toLowerCase()
      .includes(term.trim().toLowerCase()),
  )
  visible.sort((a, b) => Number(b.id === selected) - Number(a.id === selected))
  const existing = new Set(profiles.map((x) => profileKey(x.name)))
  const count = preview?.items.filter((p) => !existing.has(profileKey(p.name))).length ?? 0
  const choices = visible.filter(portable).map((p) => p.id)
  const all = !!choices.length && choices.every((id) => marked.includes(id))
  function save() {
    fail('')
    try {
      const file = packConnections(profiles.filter((p) => marked.includes(p.id)))
      download(file, 'DBSail-connections.json', 'application/json')
    } catch (e) {
      fail(message(e))
    }
  }
  async function pick() {
    fail('')
    try {
      const f = await readFile('.json')
      if (!f) return
      if (f.size > 2 * 1024 * 1024) throw new Error(tr('配置文件请限制在 2 MB 内。'))
      const file = await f.text()
      reveal({ file, items: unpackConnections(file) })
    } catch (e) {
      fail(message(e))
    }
  }
  async function load() {
    if (!preview || !count || busy) return
    fail('')
    lock(true)
    try {
      const added = await call('importProfiles', { file: preview.file })
      set((s) => ({ profiles: [...s.profiles, ...added] }))
      reveal(undefined)
      filter('')
      mark([])
      toast(tr('已导入 ') + added.length + tr(' 个连接配置，尚未连接数据库'))
    } catch (e) {
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  return (
    <Modal
      title={preview ? tr('预览连接列表') : tr('管理连接')}
      icon={FolderCog}
      width={796}
      css="manager-dialog"
      onClose={() => {
        if (!busy) dismiss()
      }}
      footer={
        preview ? (
          <>
            <small>{tr('{0} 个 · 跳过同名 {1} 个', count, preview.items.length - count)}</small>
            <span className="grow" />
            <Button
              disabled={busy}
              onClick={() => {
                fail('')
                reveal(undefined)
              }}
            >
              {tr('返回')}
            </Button>
            <Button busy={busy} tone="primary" onClick={load} disabled={!count}>
              {tr('确认导入')}
            </Button>
          </>
        ) : (
          <>
            <Button icon={Upload} disabled={!!access?.managed && access.role !== 'admin'} onClick={pick}>
              {tr('导入配置')}
            </Button>
            <Button icon={Download} onClick={save} disabled={!marked.length}>
              {tr('导出已选')}
              {marked.length ? ' (' + marked.length + ')' : ''}
            </Button>
            <span className="grow" />
            <Button tone="primary" onClick={dismiss}>
              {tr('完成')}
            </Button>
          </>
        )
      }
    >
      {preview ? (
        <p>{tr('请核对目标主机。导入会保留同名连接，生产环境默认只读，首次使用时再连接。')}</p>
      ) : (
        <>
          <label className="input-icon">
            <Search size={15} />
            <input
              type="search"
              value={term}
              aria-label={tr('筛选已保存的连接')}
              placeholder={tr('搜索名称、地址、环境或分组')}
              onChange={(e) => filter(e.target.value)}
            />
          </label>
        </>
      )}
      <div className="organize-list">
        {preview ? (
          preview.items.map((p) => (
            <div className="organize-row" key={p.name}>
              <EngineIcon engine={p.engine} />
              <strong className="truncate">{p.name}</strong>
              <span className="truncate">
                {p.host}:{p.port} / {p.database}
              </span>
              <small>{environments[p.env]}</small>
              <small>{existing.has(profileKey(p.name)) ? tr('同名跳过') : tr('将新建')}</small>
            </div>
          ))
        ) : (
          <>
            <div className="organize-row organize-title">
              <input
                type="checkbox"
                aria-label={tr('选择可导出的连接')}
                checked={all}
                disabled={!choices.length}
                onChange={() =>
                  mark(
                    all
                      ? marked.filter((id) => !choices.includes(id))
                      : [...new Set([...marked, ...choices])],
                  )
                }
              />
              <span>
                {tr('连接 · ')}
                {visible.length}
              </span>
              <span>{tr('环境')}</span>
              <span>{tr('分组 · 回车保存')}</span>
              <span>{tr('置顶')}</span>
            </div>
            {visible.map((p) => (
              <div className={cx('organize-row', p.id === selected && 'current')} key={p.id}>
                <input
                  type="checkbox"
                  checked={marked.includes(p.id)}
                  disabled={!portable(p)}
                  aria-label={tr('导出 · ') + p.name}
                  onChange={(e) =>
                    mark(e.target.checked ? [...marked, p.id] : marked.filter((id) => id !== p.id))
                  }
                />
                <div className="organize-profile">
                  <EngineIcon engine={p.engine} />
                  <div>
                    <strong className="truncate">{p.name}</strong>
                    <small className="truncate">
                      {cats[p.id] || trees[p.id] ? tr('已连接') : tr('未连接')} ·{' '}
                      {p.host ? p.host + ':' + p.port + ' / ' : ''}
                      {p.database}
                    </small>
                  </div>
                </div>
                <span className={cx('env', p.env)}>{environments[p.env]}</span>
                {p.managed === 'team' || access?.role === 'viewer' ? (
                  <span className="muted">{tr('由团队管理员管理')}</span>
                ) : (
                  <GroupEntry p={p} groups={groups} />
                )}
                <IconButton
                  icon={p.pinned ? PinOff : Pin}
                  className={cx(p.pinned && 'accent')}
                  disabled={p.managed === 'team' || access?.role === 'viewer'}
                  title={(p.pinned ? tr('取消置顶 · ') : tr('置顶 · ')) + p.name}
                  onClick={() => pinProfile(p)}
                />
              </div>
            ))}
            {!visible.length && (
              <Empty icon={FolderCog} title={profiles.length ? tr('没有匹配的连接') : tr('尚未保存连接')}>
                {tr('可以导入已有的 DBSail 连接列表。')}
              </Empty>
            )}
          </>
        )}
      </div>
      {!preview && (
        <p className="muted">
          {tr(
            '导出包含主机、库名和用户名，请妥善保管。密码、密钥和证书不会写入文件。本地文件、SSH 和自定义证书连接仅可在本机整理。',
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
    </Modal>
  )
}
