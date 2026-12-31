import { useMemo, useState, type ReactNode } from 'react'
import { Check, Copy, LayoutDashboard, Link2, Save, Share2 } from 'lucide-react'
import { tr, rowCount, language } from '../../../shared/i18n'
import { chartValues, selectData, suggestedColumns } from '../../../shared/reports'
import { binaryField, numericField } from '../../../shared/sql/results'
import type { Report, ReportChart, ReportData } from '../../../shared/workspace'
import { call, message } from '../../api'
import { ask, copyText, dismiss, openModal, useApp, type Modal as Dialog } from '../../state'
import { Button, Field, Modal } from '../../primitives'
import { Preview, ResultTable } from './Preview'

type Input = Extract<Dialog, { kind: 'report' }>
const chartNames = () => ({
  table: tr('表格'),
  bar: tr('柱状图'),
  line: tr('折线图'),
  metric: tr('单值指标'),
})
function Pick({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string
  onChange: (s: string) => void
  children: ReactNode
}) {
  return (
    <Field label={label}>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </Field>
  )
}
export function ReportForm({
  modal,
  existing,
  reports,
  onBack,
}: {
  modal: Input
  existing?: Report
  reports: Report[]
  onBack?: () => void
}) {
  const { grid, share } = modal
  const info = useApp((s) => s.info)!
  const [title, name] = useState(modal.title.slice(0, 100))
  const [note, describe] = useState(existing?.note ?? modal.preset?.note ?? '')
  const [chart, plot] = useState<ReportChart>(existing?.chart ?? modal.chart ?? 'table')
  const [limit, rows] = useState(Math.min(grid.rows.length, 500))
  const [minutes, expire] = useState(60)
  const [members, restrict] = useState(info.mode === 'team')
  const [selected, choose] = useState<number[]>(() =>
    existing ? grid.fields.map((_, i) => i) : suggestedColumns(grid),
  )
  const [label, category] = useState(existing?.label ?? modal.preset?.label ?? selected[0] ?? 0)
  const [metric, value] = useState(
    existing?.metric ??
      modal.preset?.metric ??
      selected.find((i) => numericField(grid, i)) ??
      selected.at(-1) ??
      0,
  )
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const [issued, publish] = useState<{ url: string; expires: number }>()
  const [replace, target] = useState(existing?.id ?? '')
  const [checked, confirm] = useState(false)
  const snapshot = useMemo(() => selectData(grid, selected, limit), [grid, selected, limit])
  const data: ReportData = {
    title: title.trim(),
    note: note.trim(),
    chart,
    ...snapshot,
    label: Math.max(0, selected.indexOf(label)),
    metric: Math.max(0, selected.indexOf(metric)),
  }
  const invalid =
    !data.title ||
    !data.fields.length ||
    !data.rows.length ||
    limit < 1 ||
    !Number.isInteger(limit) ||
    limit > Math.min(500, grid.rows.length) ||
    (chart !== 'table' && !chartValues(data).length)
  function toggle(i: number) {
    const next = selected.includes(i)
      ? selected.filter((k) => k !== i)
      : [...selected, i].sort((a, b) => a - b)
    choose(next)
    confirm(false)
  }
  async function save() {
    if (busy || invalid) return
    warn('')
    wait(true)
    try {
      if (share) {
        if (!checked) return
        const result = await call('shareReport', { data, minutes, membersOnly: members })
        publish({ url: location.origin + '/#share=' + result.token, expires: result.expires })
      } else {
        const original = reports.find((x) => x.id === replace)
        if (
          original &&
          !existing &&
          !(await ask({
            title: tr('覆盖报表 {0}？', original.title),
            description: tr('原快照将被替换，已分享的副本不受影响。'),
            accept: tr('更新报表'),
            danger: true,
          }))
        )
          return
        await call('saveReport', { data, id: original?.id, updated: original?.updated })
        openModal({ kind: 'dashboard' })
      }
    } catch (e) {
      warn(message(e))
    } finally {
      wait(false)
    }
  }
  if (issued)
    return (
      <Modal
        width={610}
        title={tr('已生成只读链接')}
        icon={Check}
        footer={
          <>
            <Button onClick={() => openModal({ kind: 'dashboard', shares: true })}>{tr('管理分享')}</Button>
            <Button tone="primary" icon={Copy} onClick={() => copyText(issued.url)}>
              {tr('复制链接')}
            </Button>
          </>
        }
      >
        <p>{members ? tr('持有链接的团队成员可查看。') : tr('持有链接的人均可查看，请妥善保管。')}</p>
        <input
          className="report-url"
          readOnly
          value={issued.url}
          onFocus={(e) => e.target.select()}
          aria-label={tr('只读链接')}
        />
        <p className="report-sub">
          {tr('截止时间')} · {new Date(issued.expires).toLocaleString(language())}
        </p>
        {info.mode === 'local' && (
          <p className="report-sub">{tr('本机链接仅能在这台电脑上使用，浏览器服务必须保持运行。')}</p>
        )}
      </Modal>
    )
  const options = data.fields.map((f, i) => (
    <option value={selected[i]} key={i}>
      {f}
    </option>
  ))
  return (
    <Modal
      width={960}
      title={share ? tr('分享只读结果') : existing ? tr('编辑报表') : tr('保存到仪表板')}
      icon={share ? Share2 : LayoutDashboard}
      onClose={onBack ?? dismiss}
      footer={
        <>
          <span className="muted truncate">
            {rowCount(data.rows.length)} · {tr('{0} 列', data.fields.length)}
            {data.more && ' · ' + tr('部分结果')}
          </span>
          <span className="grow" />
          <Button onClick={onBack ?? dismiss}>{tr('取消')}</Button>
          <Button
            tone="primary"
            disabled={invalid || (share && !checked)}
            busy={busy}
            icon={share ? Link2 : Save}
            onClick={save}
          >
            {share ? tr('生成只读链接') : replace ? tr('更新报表') : tr('保存报表')}
          </Button>
        </>
      }
    >
      <div className="report-form">
        <div className="report-settings">
          <Field label={tr('报表名称')}>
            <input maxLength={100} value={title} onChange={(e) => name(e.target.value)} />
          </Field>
          <Field label={tr('说明（可选）')}>
            <input maxLength={500} value={note} onChange={(e) => describe(e.target.value)} />
          </Field>
          {!share && !existing && reports.length > 0 && (
            <Pick label={tr('保存位置')} value={replace} onChange={target}>
              <option value="">{tr('新增报表')}</option>
              {reports.map((r) => (
                <option key={r.id} value={r.id}>
                  {tr('更新 {0}', r.title)}
                </option>
              ))}
            </Pick>
          )}
          <div className="report-pair">
            <Pick label={tr('展示方式')} value={chart} onChange={(s) => plot(s as ReportChart)}>
              {Object.entries(chartNames()).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Pick>
            <Field label={tr('前 N 行')}>
              <input
                type="number"
                min={1}
                max={Math.min(grid.rows.length, 500)}
                value={limit || ''}
                onChange={(e) => {
                  rows(+e.target.value)
                  confirm(false)
                }}
              />
            </Field>
          </div>
          {chart !== 'table' && (
            <div className="report-pair">
              <Pick label={tr('分类')} value={String(selected[data.label])} onChange={(s) => category(+s)}>
                {options}
              </Pick>
              <Pick label={tr('数值')} value={String(selected[data.metric])} onChange={(s) => value(+s)}>
                {options}
              </Pick>
            </div>
          )}
          {share && (
            <Pick
              label={tr('链接有效期')}
              value={String(minutes)}
              onChange={(s) => {
                expire(+s)
                confirm(false)
              }}
            >
              <option value="10">{tr('10 分钟')}</option>
              <option value="60">{tr('1 小时')}</option>
              <option value="1440">{tr('24 小时')}</option>
              <option value="10080">{tr('7 天')}</option>
            </Pick>
          )}
          {share && info.mode === 'team' && (
            <label className="report-check">
              <input
                type="checkbox"
                checked={members}
                disabled={!info.publicShares}
                onChange={(e) => {
                  restrict(e.target.checked)
                  confirm(false)
                }}
              />
              {tr('仅登录的团队成员可查看')}
            </label>
          )}
          <span className="report-sub">
            {tr('最多 500 行、60 列、1 MiB。只保存选定列的快照，不包含 SQL 或连接配置。')}
          </span>
          <div className="report-columns">
            {grid.fields.map((f, i) => (
              <label className="report-check" key={i} title={f.name}>
                <input
                  type="checkbox"
                  checked={selected.includes(i)}
                  disabled={binaryField(f) || (!selected.includes(i) && selected.length >= 60)}
                  onChange={() => toggle(i)}
                />
                <span className="truncate">{f.name}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="report-preview">
          <h3>{data.title || tr('预览')}</h3>
          <p className="report-sub">{data.note}</p>
          {data.fields.length ? (
            <>
              <Preview data={data} />
              {chart !== 'table' && <ResultTable data={data} />}
            </>
          ) : (
            <p>{tr('请选择要保留的列。')}</p>
          )}
          {share && (
            <>
              <p className="report-sub">
                {info.mode === 'local'
                  ? tr('本机链接仅能在这台电脑上使用，浏览器服务必须保持运行。')
                  : members
                    ? tr('持有链接的团队成员可查看。')
                    : tr('持有链接的人均可查看，请妥善保管。')}
              </p>
              <label className="report-check">
                <input type="checkbox" checked={checked} onChange={(e) => confirm(e.target.checked)} />
                {tr('我已检查选中列和数据，确认可分享。')}
              </label>
            </>
          )}
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </Modal>
  )
}
