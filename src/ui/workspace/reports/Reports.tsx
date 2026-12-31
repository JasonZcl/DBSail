import { useEffect, useState } from 'react'
import { LayoutDashboard, Link2, Pencil, RefreshCw, Share2, Trash2 } from 'lucide-react'
import type { Reports as Board, Report } from '../../../shared/workspace'
import { tr, rowCount, language } from '../../../shared/i18n'
import { call, message, native } from '../../api'
import { ask, dismiss, openModal, useApp, type Modal as Dialog } from '../../state'
import { Button, Empty, Modal, Spinner, cx } from '../../primitives'
import { Preview, ResultTable } from './Preview'
import { ReportForm } from './ReportForm'

const grid = (r: Report) => ({
  fields: r.fields.map((name) => ({ name, type: '' })),
  rows: r.rows,
  more: r.more,
  affected: 0,
})
export default function Reports({ modal }: { modal: Extract<Dialog, { kind: 'dashboard' | 'report' }> }) {
  const [board, show] = useState<Board>()
  const [links, tab] = useState(modal.kind === 'dashboard' && !!modal.shares)
  const [active, view] = useState<Report>()
  const [editing, edit] = useState(false)
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const viewer = useApp((s) => s.info?.membership?.role === 'viewer')
  async function load(task?: () => Promise<unknown>) {
    if (busy) return
    wait(true)
    warn('')
    try {
      await task?.()
      show(await call('reports'))
      view(undefined)
      edit(false)
    } catch (e) {
      warn(message(e))
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void load()
  }, [modal])
  if (modal.kind === 'report' && board) return <ReportForm modal={modal} reports={board.reports} />
  if (active && editing && board)
    return (
      <ReportForm
        modal={{ kind: 'report', grid: grid(active), title: active.title, share: false }}
        reports={board.reports}
        existing={active}
        onBack={() => edit(false)}
      />
    )
  if (active)
    return (
      <Modal
        icon={LayoutDashboard}
        width={900}
        title={active.title}
        onClose={() => view(undefined)}
        footer={
          <>
            <Button
              icon={Trash2}
              onClick={() =>
                load(async () => {
                  if (
                    await ask({
                      title: tr('删除报表 {0}？', active.title),
                      description: tr('已分享的副本需在管理分享中单独撤销。'),
                      danger: true,
                      accept: tr('删除'),
                    })
                  )
                    await call('removeReport', { id: active.id, updated: active.updated })
                })
              }
            >
              {tr('删除')}
            </Button>
            <span className="grow" />
            {!native && !viewer && (
              <Button
                icon={Share2}
                onClick={() =>
                  openModal({
                    kind: 'report',
                    grid: grid(active),
                    title: active.title,
                    chart: active.chart,
                    preset: { label: active.label, metric: active.metric, note: active.note },
                    share: true,
                  })
                }
              >
                {tr('分享只读结果')}
              </Button>
            )}
            <Button icon={Pencil} onClick={() => edit(true)}>
              {tr('编辑报表')}
            </Button>
            <Button tone="primary" onClick={() => view(undefined)}>
              {tr('返回仪表板')}
            </Button>
          </>
        }
      >
        {error && <p className="inline-error">{error}</p>}
        <p className="report-sub">
          {new Date(active.updated).toLocaleString(language())} · {rowCount(active.rows.length)}{' '}
          {active.more && tr('部分结果')}
        </p>
        <p>{active.note}</p>
        <Preview data={active} />
        {active.chart !== 'table' && <ResultTable data={active} />}
      </Modal>
    )
  return (
    <Modal
      icon={LayoutDashboard}
      title={tr('报表仪表板')}
      width={950}
      footer={
        <>
          <span className="muted truncate">{tr('个人快照不会自动查询数据库。')}</span>
          <span className="grow" />
          <Button icon={RefreshCw} busy={busy} onClick={() => load()}>
            {tr('刷新')}
          </Button>
          <Button onClick={dismiss}>{tr('关闭')}</Button>
        </>
      }
    >
      {!native && (
        <div className="segment report-tabs">
          <button className={cx(!links && 'active')} onClick={() => tab(false)}>
            {tr('我的报表')}
          </button>
          <button className={cx(links && 'active')} onClick={() => tab(true)}>
            {tr('管理分享')}
          </button>
        </div>
      )}
      {error && <p className="inline-error">{error}</p>}
      {!board ? (
        busy && <Spinner />
      ) : links ? (
        <div className="report-links">
          {board.shares.map((s) => (
            <div key={s.id} className="report-info">
              <Link2 size={17} />
              <div className="grow">
                <strong>{s.title}</strong>
                <p className="report-sub">
                  {s.membersOnly ? tr('仅团队成员') : tr('持有链接可见')} · {rowCount(s.rows)} ·{' '}
                  {tr('截止时间')} {new Date(s.expires).toLocaleString(language())}
                </p>
              </div>
              <Button
                small
                icon={Trash2}
                disabled={busy}
                onClick={() =>
                  load(async () => {
                    if (
                      await ask({
                        title: tr('撤销分享 {0}？', s.title),
                        description: tr('链接将立即失效。无法收回已复制的内容。'),
                        danger: true,
                        accept: tr('撤销分享'),
                      })
                    )
                      await call('revokeShare', { id: s.id })
                  })
                }
              >
                {tr('撤销分享')}
              </Button>
            </div>
          ))}
          {!board.shares.length && <Empty title={tr('没有有效的分享链接')} icon={Link2} />}
        </div>
      ) : board.reports.length ? (
        <div className="report-cards">
          {board.reports.map((r) => (
            <button key={r.id} className="report-card" onClick={() => view(r)}>
              <strong className="truncate">{r.title}</strong>
              <Preview data={r} compact />
              <span className="report-sub truncate">
                {new Date(r.updated).toLocaleString(language())} · {rowCount(r.rows.length)}{' '}
                {r.more && tr('部分结果')}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <Empty
          icon={LayoutDashboard}
          title={tr('仪表板还是空的')}
          description={tr('运行查询后，从「结果工具」保存报表，或在图表中点击「保存图表」。')}
        />
      )}
    </Modal>
  )
}
