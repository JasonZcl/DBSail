import { useEffect, useState } from 'react'
import { Check, ClipboardCheck, Download, Search, X } from 'lucide-react'
import Papa from 'papaparse'
import { language, tr } from '../../../shared/i18n'
import type { Approval, AuditItem } from '../../../shared/workspace'
import { call, download, message } from '../../api'
import { ask } from '../../state'
import { Button, cx, Empty } from '../../primitives'
import type { Panel } from './TeamCenter'

const date = (n: number) => new Date(n).toLocaleString(language(), { hour12: false })
const reviewLabel = (v: Approval['state']) =>
  ({
    pending: tr('待审批'),
    approved: tr('已批准'),
    denied: tr('已拒绝'),
    used: tr('已使用'),
    expired: tr('已过期'),
    cancelled: tr('已撤销'),
  })[v]
function Review({ item, user, data, submit, busy }: Panel & { item: Approval }) {
  const [comment, input] = useState('')
  const mine = item.requester === user
  const canAct = item.state === 'pending' && !mine && ['admin', 'reviewer'].includes(data.membership.role)
  function decide(action: 'approve' | 'deny' | 'cancel') {
    submit(async () => {
      const title =
        action === 'approve'
          ? tr('批准一次生产变更？')
          : action === 'deny'
            ? tr('拒绝此申请？')
            : tr('撤销自己的申请？')
      if (
        !(await ask({
          title,
          description: item.requester + ' · ' + item.target,
          code: item.sql,
          danger: true,
          accept: tr('确认'),
        }))
      )
        return
      await call('teamReview', { id: item.id, action, comment })
    })
  }
  return (
    <details className="review-item" open={item.state === 'pending' || item.state === 'approved'}>
      <summary>
        <span className={cx('team-state', item.state)}>{reviewLabel(item.state)}</span>
        <strong>{item.requester}</strong> · {item.target} <small>{date(item.created)}</small>
      </summary>
      <pre>{item.sql}</pre>
      <div className="team-note">
        {tr('截止时间')} · {date(item.expires)}
        {item.reviewer && ' · ' + item.reviewer}
        {item.comment && ' · ' + item.comment}
      </div>
      {item.parameters.length > 0 && (
        <p className="team-note">
          {tr('参数值已隐藏。执行时必须使用申请时相同的值。')} {item.parameters.join(', ')}
        </p>
      )}
      {canAct ? (
        <div className="team-row">
          <input
            className="grow"
            placeholder={tr('审核意见（可选）')}
            maxLength={300}
            value={comment}
            onChange={(e) => input(e.target.value)}
          />
          <Button small disabled={busy} icon={X} onClick={() => decide('deny')}>
            {tr('拒绝')}
          </Button>
          <Button small disabled={busy} icon={Check} tone="primary" onClick={() => decide('approve')}>
            {tr('批准一次')}
          </Button>
        </div>
      ) : (
        mine &&
        ['pending', 'approved'].includes(item.state) && (
          <Button small disabled={busy} onClick={() => decide('cancel')}>
            {tr('撤销申请')}
          </Button>
        )
      )}
    </details>
  )
}
export function ReviewPanel(props: Panel) {
  const { data } = props
  return (
    <>
      <p className="team-note">
        {tr(
          '生产变更需他人审批。申请后 24 小时内，在原查询标签重新执行完全相同的 SQL。每次批准仅使用一次，不会自动执行。',
        )}
      </p>
      <div className="team-scroll">
        {data.approvals.map((item) => (
          <Review key={item.id} {...props} item={item} />
        ))}
        {!data.approvals.length && (
          <Empty
            icon={ClipboardCheck}
            title={tr('暂无审批记录')}
            description={tr('在查询编辑器中确认生产变更后即可提交。')}
          />
        )}
      </div>
    </>
  )
}
const statusLabel = (v: AuditItem['status']) =>
  ({ ok: tr('成功'), error: tr('失败'), blocked: tr('已阻止'), pending: tr('待审批') })[v]
const actionLabel = (v: string) =>
  (
    ({
      login: tr('登录'),
      logout: tr('退出登录'),
      connect: tr('连接'),
      disconnect: tr('断开'),
      execute: tr('执行 SQL'),
      browse: tr('浏览数据'),
      teamAccount: tr('成员与权限'),
      teamPublish: tr('分发连接'),
      teamReview: tr('SQL 审批'),
      teamRevoke: tr('撤销分发'),
      transaction: tr('事务'),
      save: tr('保存连接'),
      apply: tr('表格写入'),
      remove: tr('移除连接'),
      transfer: tr('跨库传输'),
      import: tr('导入'),
      backup: tr('备份'),
      restore: tr('恢复'),
    }) as Record<string, string>
  )[v] ?? v
export function AuditPanel({ data, refresh }: Panel & { refresh: number }) {
  const [actor, who] = useState('')
  const [search, filter] = useState('')
  const [status, pick] = useState<AuditItem['status'] | ''>('')
  const [entries, show] = useState<AuditItem[]>([])
  const [page, move] = useState<number[]>([])
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    let live = true
    wait(true)
    const timer = setTimeout(() => {
      void call('teamAudit', {
        actor: actor || undefined,
        status: status || undefined,
        search,
        before: page.at(-1),
      })
        .then((rows) => {
          if (live) {
            show(rows)
            warn('')
          }
        })
        .catch((e) => {
          if (live) warn(message(e))
        })
        .finally(() => {
          if (live) wait(false)
        })
    }, 180)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [actor, status, search, page, refresh])
  const headers = [
    tr('时间'),
    tr('账号'),
    tr('操作'),
    tr('目标'),
    tr('摘要'),
    tr('状态'),
    tr('耗时'),
    tr('行数'),
    'SQL ID',
  ]
  function save() {
    const rows = entries.map((e) => [
      new Date(e.time).toISOString(),
      e.actor,
      e.action,
      e.target,
      e.summary,
      e.status,
      e.duration,
      e.count,
      e.fingerprint,
    ])
    download(
      '\ufeff' + Papa.unparse([headers, ...rows], { escapeFormulae: true }),
      'DBSail-audit.csv',
      'text/csv;charset=utf-8',
    )
  }
  return (
    <>
      <div className="team-row">
        <Search size={15} />
        <input
          className="grow"
          placeholder={tr('搜索操作、目标、SQL 动词或指纹')}
          value={search}
          maxLength={120}
          onChange={(e) => {
            filter(e.target.value)
            move([])
          }}
        />
        <select
          aria-label={tr('筛选账号')}
          value={actor}
          onChange={(e) => {
            who(e.target.value)
            move([])
          }}
        >
          <option value="">{tr('全部账号')}</option>
          {data.members.map((m) => (
            <option key={m.name} value={m.name}>
              {m.name}
            </option>
          ))}
        </select>
        <select
          aria-label={tr('筛选状态')}
          value={status}
          onChange={(e) => {
            pick(e.target.value as AuditItem['status'] | '')
            move([])
          }}
        >
          <option value="">{tr('全部状态')}</option>
          {(['ok', 'blocked', 'error', 'pending'] as const).map((s) => (
            <option key={s} value={s}>
              {statusLabel(s)}
            </option>
          ))}
        </select>
        <Button disabled={busy || !entries.length} icon={Download} onClick={save}>
          {tr('导出本页')}
        </Button>
      </div>
      {error && <p className="inline-error">{error}</p>}
      <div className="team-scroll">
        <table className="team-table audit-rows">
          <thead>
            <tr>
              {headers.slice(0, 8).map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.sequence}>
                <td>{date(e.time)}</td>
                <td>{e.actor}</td>
                <td title={e.action}>{actionLabel(e.action)}</td>
                <td>{e.target}</td>
                <td>
                  {e.summary}
                  {e.fingerprint && <small>{e.fingerprint}</small>}
                </td>
                <td>
                  <span className={cx('team-state', e.status)}>{statusLabel(e.status)}</span>
                </td>
                <td>{e.duration} ms</td>
                <td>{e.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!busy && !entries.length && <p className="team-note">{tr('暂无匹配的审计记录。')}</p>}
      </div>
      <div className="team-row">
        <span className="team-note grow">
          {tr('审计记录不含 SQL 正文、密码或参数值。保留最近约 10 万条。')}
        </span>
        <Button small disabled={!page.length || busy} onClick={() => move(page.slice(0, -1))}>
          {tr('上一页')}
        </Button>
        <Button
          small
          disabled={entries.length < 100 || busy}
          onClick={() => move([...page, entries.at(-1)!.sequence])}
        >
          {tr('下一页')}
        </Button>
      </div>
    </>
  )
}
