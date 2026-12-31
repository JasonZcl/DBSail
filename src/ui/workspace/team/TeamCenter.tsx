import { useEffect, useState } from 'react'
import { Check, Copy, KeyRound, Plus, RefreshCw, Users } from 'lucide-react'
import { tr } from '../../../shared/i18n'
import {
  roles,
  type AccountUpdate,
  type Member,
  type TeamOverview,
  type TeamRole,
} from '../../../shared/workspace'
import { call, message } from '../../api'
import { ask, copyText, dismiss, useApp } from '../../state'
import { Button, cx, Modal, Spinner } from '../../primitives'
import { AuditPanel, ReviewPanel } from './Reviews'
import { Sources } from './Sources'
import './team.css'

export interface Panel {
  data: TeamOverview
  user: string
  busy: boolean
  submit: (fn: () => Promise<unknown>) => void
}
type Page = 'accounts' | 'sources' | 'audit' | 'reviews'
export const roleLabel = (role: TeamRole) =>
  ({ admin: tr('管理员'), reviewer: tr('审核员'), member: tr('普通成员'), viewer: tr('只读成员') })[role]
const roleHint = (role: TeamRole) =>
  ({
    admin: tr('管理账号和数据源，查看审计，审核其他成员的申请。'),
    reviewer: tr('可查询和编辑数据，审核其他成员的生产 SQL。'),
    member: tr('使用获授权的数据源，生产写入需审批。'),
    viewer: tr('只能查询。不能改库、分发连接或发布共享内容。'),
  })[role]

function RolePicker({
  name,
  value,
  disabled,
  onChange,
}: {
  name: string
  value: TeamRole
  disabled?: boolean
  onChange: (role: TeamRole) => void
}) {
  return (
    <select
      aria-label={name}
      title={roleHint(value)}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as TeamRole)}
    >
      {roles.map((r) => (
        <option key={r} value={r}>
          {roleLabel(r)}
        </option>
      ))}
    </select>
  )
}
function Accounts({ data, user, busy, submit }: Panel) {
  const [name, type] = useState('')
  const [role, select] = useState<TeamRole>('viewer')
  const [issued, show] = useState<{ name: string; key: string }>()
  function save(a: AccountUpdate) {
    submit(async () => {
      if (
        a.action !== 'create' &&
        !(await ask({
          title: tr('确认变更账号 {0}？', a.name),
          description:
            (a.action === 'role' ? roleLabel(a.role) + ' · ' + roleHint(a.role) + '\n' : '') +
            tr('此成员的当前会话将断开，未提交事务将回滚，相关审批作废。轮换密钥会立即使旧密钥失效。'),
          danger: true,
          accept: tr('确认变更'),
        }))
      )
        return
      const { key } = await call('teamAccount', a)
      if (key) show({ name: a.name, key })
      if (a.action === 'create') type('')
    })
  }
  const canEdit = (m: Member) => !busy && m.name !== user && !m.protected && !issued
  return (
    <>
      {issued ? (
        <div className="team-secret">
          <strong>{tr('请立即保存 {0} 的访问密钥，仅显示这一次。', issued.name)}</strong>
          <div className="team-row">
            <code>{issued.key}</code>
            <Button small icon={Copy} onClick={() => copyText(issued.key)}>
              {tr('复制密钥')}
            </Button>
            <Button small icon={Check} onClick={() => show(undefined)}>
              {tr('已保存密钥')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="team-row">
          <input
            placeholder={tr('账号名，支持汉字、字母、数字、下划线和连字符')}
            value={name}
            maxLength={40}
            onChange={(e) => type(e.target.value)}
            className="grow"
          />
          <RolePicker name={tr('新账号角色')} value={role} onChange={select} />
          <Button
            icon={Plus}
            tone="primary"
            disabled={busy || !/^[\p{L}\d_-]{1,40}$/u.test(name)}
            onClick={() => save({ name, action: 'create', role })}
          >
            {tr('创建账号')}
          </Button>
        </div>
      )}
      <p className="team-note">
        {roleLabel(role)} · {roleHint(role)}
      </p>
      <div className="team-scroll">
        <table className="team-table">
          <thead>
            <tr>
              <th>{tr('账号')}</th>
              <th>{tr('身份来源')}</th>
              <th>{tr('角色')}</th>
              <th>{tr('状态')}</th>
              <th>{tr('操作')}</th>
            </tr>
          </thead>
          <tbody>
            {data.members.map((m) => (
              <tr key={m.name}>
                <td>
                  <strong>{m.name}</strong>
                  {m.protected && <small>{tr('部署管理员')}</small>}
                </td>
                <td>
                  {m.kind === 'file' ? tr('用户文件') : m.kind === 'identity' ? tr('企业身份') : tr('工作区')}
                </td>
                <td>
                  <RolePicker
                    name={tr('{0} 的角色', m.name)}
                    value={m.role}
                    disabled={!canEdit(m)}
                    onChange={(role) => save({ name: m.name, action: 'role', role })}
                  />
                </td>
                <td>
                  <span className={cx('team-state', m.enabled ? 'ok' : 'denied')}>
                    {m.enabled ? tr('已启用') : tr('已停用')}
                  </span>
                </td>
                <td>
                  <div className="team-row">
                    <Button
                      small
                      disabled={!canEdit(m)}
                      onClick={() => save({ name: m.name, action: m.enabled ? 'disable' : 'enable' })}
                    >
                      {m.enabled ? tr('停用') : tr('启用')}
                    </Button>
                    {m.kind === 'generated' && (
                      <Button
                        small
                        icon={KeyRound}
                        disabled={!canEdit(m)}
                        onClick={() => save({ name: m.name, action: 'rotate' })}
                      >
                        {tr('轮换密钥')}
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
export default function TeamCenter({ initial }: { initial?: Page }) {
  const info = useApp((s) => s.info)!
  const [data, show] = useState<TeamOverview>()
  const [page, select] = useState<Page>(
    initial ?? (info.membership?.role === 'admin' ? 'accounts' : 'reviews'),
  )
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const [refresh, renew] = useState(0)
  async function submit(fn?: () => Promise<unknown>) {
    if (busy) return
    wait(true)
    warn('')
    try {
      await fn?.()
      const next = await call('teamOverview')
      show(next)
      renew((n) => n + 1)
      if (next.membership.role !== 'admin') select('reviews')
    } catch (e) {
      warn(message(e))
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void submit()
  }, [])
  const sections: [Page, string][] = [['reviews', tr('SQL 审批')]]
  if (data?.membership.role === 'admin')
    sections.unshift(['accounts', tr('成员与权限')], ['sources', tr('共享数据源')])
  if (data?.membership.role === 'admin') sections.push(['audit', tr('操作审计')])
  const panel = data && { data, user: info.user, busy, submit }
  return (
    <Modal
      width={950}
      css="team-dialog"
      icon={Users}
      title={tr('团队工作区')}
      footer={
        <>
          <span className="muted truncate">
            {info.user} · {data && roleLabel(data.membership.role)}
          </span>
          <span className="grow" />
          <Button icon={RefreshCw} busy={busy} onClick={() => submit()}>
            {tr('刷新')}
          </Button>
          <Button onClick={dismiss}>{tr('关闭')}</Button>
        </>
      }
    >
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {!panel || !data ? (
        busy && <Spinner />
      ) : !data.membership.managed ? (
        <p>{tr('当前沿用用户文件权限。部署者可配置 DBSAIL_ADMINS 启用成员管理、数据源分发和审批。')}</p>
      ) : (
        <>
          <nav className="team-tabs">
            {sections.map(([key, label]) => (
              <button key={key} aria-pressed={page === key} onClick={() => select(key)}>
                {label}
                {key === 'reviews' && data.approvals.some((a) => a.state === 'pending') && (
                  <b>{data.approvals.filter((a) => a.state === 'pending').length}</b>
                )}
              </button>
            ))}
          </nav>
          <section className="team-panel">
            {page === 'accounts' ? (
              <Accounts {...panel} />
            ) : page === 'sources' ? (
              <Sources {...panel} />
            ) : page === 'audit' ? (
              <AuditPanel {...panel} refresh={refresh} />
            ) : (
              <ReviewPanel {...panel} />
            )}
          </section>
        </>
      )}
    </Modal>
  )
}
