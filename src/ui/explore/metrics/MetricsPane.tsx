import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  ChartSpline,
  Download,
  Play,
  Search,
  Table2,
  Tags,
  X,
  Clock3,
  ChevronDown,
  Activity,
} from 'lucide-react'
import { language, tr } from '../../../shared/i18n'
import {
  metricGrid,
  metricRange,
  metricRanges,
  metricSelector,
  seriesLimit,
  type MetricList,
  type MetricResult,
} from '../../../shared/explore/metrics'
import { call, message } from '../../api'
import { job } from '../../workbench'
import { openModal, useApp, type InspectorTab } from '../../state'
import { Button, cx, Empty } from '../../primitives'
import { InspectorFrame } from '../InspectorFrame'
import DataGrid from '../../grid/DataGrid'
import MetricChart from './MetricChart'
import './metrics.css'

type Draft = { query: string; seconds: number; date: string; metric: string; labels: Record<string, string> }
const initial: Draft = { query: 'up', seconds: 3600, date: '', metric: 'up', labels: {} }
const nowLocal = () => {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
function selectMetric(q: Draft, metric: string, labels: Record<string, string> = {}): Draft {
  return { ...q, metric, labels, query: metricSelector(metric, labels) }
}

function LabelFilter({
  tab,
  draft,
  select,
  busy,
}: {
  tab: InspectorTab
  draft: Draft
  select: (q: Draft) => void
  busy: boolean
}) {
  const { metric, labels } = draft
  const [keys, setKeys] = useState<MetricList>()
  const [key, setKey] = useState('')
  const [values, setValues] = useState<MetricList>()
  const [error, fail] = useState('')
  const [opened, toggle] = useState(false)
  async function load(label?: string) {
    if (busy) return
    fail('')
    setValues(undefined)
    setKey(label ?? '')
    if (!label && opened) {
      toggle(false)
      return
    }
    toggle(true)
    try {
      const id = tab.profile
      const res = await job(id, tr('读取指标标签'), () => call('metricLabels', { id, metric, label }), tab.id)
      if (label) setValues(res)
      else setKeys(res)
    } catch (e) {
      fail(message(e))
    }
  }
  function change(label: string, value?: string) {
    const filters = { ...labels }
    if (value === undefined) delete filters[label]
    else filters[label] = value
    select(selectMetric(draft, metric, filters))
    setKey('')
    setValues(undefined)
    fail('')
  }
  return (
    <div className="metric-filters">
      <Button
        icon={Tags}
        tone={opened ? 'soft' : 'ghost'}
        small
        aria-expanded={opened}
        disabled={busy}
        onClick={() => void load()}
      >
        {tr('标签筛选')}
        <ChevronDown size={12} />
      </Button>
      {Object.entries(labels).map(([name, v]) => (
        <button
          key={name}
          className="metric-tag"
          disabled={busy}
          onClick={() => change(name)}
          title={tr('移除筛选条件')}
        >
          <span className="truncate">
            {name}={JSON.stringify(v)}
          </span>
          <X size={12} />
        </button>
      ))}
      {opened &&
        keys &&
        (keys.names.length ? (
          <select
            aria-label={tr('标签名')}
            value={key}
            disabled={busy}
            onChange={(e) => void load(e.target.value)}
          >
            <option value="" disabled>
              {tr('选择标签')}
            </option>
            {keys.names.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        ) : (
          <small>{tr('该指标没有可选标签')}</small>
        ))}
      {opened &&
        values &&
        (values.names.length ? (
          <select
            aria-label={tr('标签值')}
            value=""
            disabled={busy}
            onChange={(e) => change(key, values.names[Number(e.target.value)])}
          >
            <option value="" disabled>
              {tr('选择标签值')}
            </option>
            {values.names.map((v, i) => (
              <option key={i} value={i}>
                {v || '""'}
              </option>
            ))}
          </select>
        ) : (
          <small>{tr('没有标签值')}</small>
        ))}
      {opened && (keys?.limited || values?.limited) && (
        <small>{tr('仅列出前 250 项，更多条件请直接输入。')}</small>
      )}
      {error && <small className="inline-error">{error}</small>}
    </div>
  )
}

export default function MetricsPane({ tab }: { tab: InspectorTab }) {
  const id = tab.profile
  const catalog = useApp((s) => s.catalogs[id]?.metrics)
  const busy = useApp((s) => !!s.jobs[id])
  const [term, filter] = useState(''),
    [count, expand] = useState(150)
  const [q, edit] = useState(initial)
  const [applied, save] = useState<Draft>()
  const [prev, remember] = useState<Draft[]>([])
  const [result, show] = useState<MetricResult>()
  const [revision, revise] = useState(0)
  const [mode, setMode] = useState<'chart' | 'grid'>('chart')
  const [error, fail] = useState('')
  const [interval, auto] = useState(0)
  const changed =
    !!applied && (q.date !== applied.date || q.query !== applied.query || q.seconds !== applied.seconds)
  const matches = useMemo(
    () => catalog?.names.filter((name) => name.toLowerCase().includes(term.toLowerCase().trim())) ?? [],
    [catalog, term],
  )
  const grid = useMemo(() => result && metricGrid(result), [result])
  const hasChart = !!(result?.step && result.type === 'matrix')
  useEffect(() => {
    if (!catalog) {
      show(undefined)
      save(undefined)
      fail('')
      remember([])
      auto(0)
    }
  }, [catalog])
  async function run(draft = q, action: 'new' | 'back' | 'repeat' = 'new') {
    if (busy || !draft.query.trim()) return
    const { query, seconds, date } = draft
    const end = date ? Math.floor(new Date(date).getTime() / 1000) : undefined
    if (end !== undefined && (!Number.isFinite(end) || end < 0)) return fail(tr('请填写有效的结束时间。'))
    fail('')
    edit(draft)
    try {
      const response = await job(
        id,
        tr('执行 PromQL'),
        () => call('metricQuery', { id, query, seconds, end }),
        tab.id,
      )
      if (action === 'back') remember((h) => h.slice(0, -1))
      else if (applied && JSON.stringify(applied) !== JSON.stringify(draft))
        remember((h) => [...h.slice(-14), applied])
      show(response)
      save(draft)
      revise((n) => n + 1)
      if (action !== 'repeat') setMode(response.step && response.type === 'matrix' ? 'chart' : 'grid')
    } catch (e) {
      fail(message(e))
      auto(0)
    }
  }
  // Refresh only while a live, unchanged result is visible. React Activity
  // tears down the timer when this tab goes into the background.
  useEffect(() => {
    if (busy || !interval || !catalog || changed || q.date || !result || error) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void run(q, 'repeat')
    }, interval * 1000)
    return () => window.clearInterval(timer)
  }, [interval, catalog, changed, result, q, busy, error])

  return (
    <InspectorFrame tab={tab}>
      <div className="explorer-body metric-body">
        <aside className="explorer-side">
          <div className="explorer-strip">
            <strong>{tr('指标')}</strong>
            <span className="grow" />
            <small>
              {matches.length}
              {catalog?.limited ? '+' : ''}
            </small>
          </div>
          <label className="input-icon">
            <Search size={15} />
            <input
              type="search"
              value={term}
              aria-label={tr('筛选指标')}
              placeholder={tr('筛选指标')}
              onChange={(e) => {
                filter(e.target.value)
                expand(150)
              }}
            />
          </label>
          <div className="explorer-items metric-items" key={term}>
            {matches.slice(0, count).map((k) => (
              <button
                key={k}
                title={k}
                className={q.metric === k ? 'active' : ''}
                onClick={() => run(selectMetric(q, k))}
                disabled={busy}
              >
                <Activity size={14} />
                <span className="truncate">{k}</span>
              </button>
            ))}
            {count < matches.length && (
              <button className="link" onClick={() => expand(count + 150)}>
                {tr('显示更多')}
              </button>
            )}
            {!matches.length && <small>{tr('未找到指标，可直接输入 PromQL。')}</small>}
            {catalog?.limited && <small>{tr('仅加载前 5,000 个指标，其他指标可直接查询。')}</small>}
          </div>
        </aside>
        <section className="explorer-main">
          <div className="explorer-conditions">
            <div className="explorer-strip metric-bar">
              <Button
                icon={ArrowLeft}
                small
                tone="ghost"
                title={tr('重新查询上一次结果')}
                disabled={busy || !prev.length}
                onClick={() => run(prev.at(-1), 'back')}
              />
              <strong>PromQL</strong>
              <span className="grow" />
              <Button
                icon={Clock3}
                small
                tone={q.date ? 'soft' : 'ghost'}
                aria-pressed={!!q.date}
                title={q.date ? tr('恢复当前时间') : tr('指定结束时间')}
                onClick={() => {
                  auto(0)
                  edit({ ...q, date: q.date ? '' : nowLocal() })
                }}
              />
              <select
                value={q.seconds}
                aria-label={tr('查询时间范围')}
                onChange={(e) => edit({ ...q, seconds: Number(e.target.value) })}
              >
                {metricRanges.map((r) => (
                  <option key={r} value={r}>
                    {metricRange(r)}
                  </option>
                ))}
              </select>
              <select
                value={interval}
                aria-label={tr('自动刷新')}
                title={tr('自动刷新')}
                disabled={!!q.date}
                onChange={(e) => auto(Number(e.target.value))}
              >
                <option value={0}>{tr('手动刷新')}</option>
                {[15, 30, 60, 300].map((n) => (
                  <option value={n} key={n}>
                    {tr('每 {0} 秒', n)}
                  </option>
                ))}
              </select>
              <Button
                tone="primary"
                small
                icon={Play}
                disabled={busy || !q.query.trim()}
                title={tr('运行 PromQL · Ctrl + Enter')}
                onClick={() => run()}
              >
                {tr('运行')}
              </Button>
            </div>
            {q.date && (
              <label className="metric-time">
                {tr('结束时间（本地）')}
                <input
                  type="datetime-local"
                  value={q.date}
                  onChange={(e) => edit({ ...q, date: e.target.value })}
                />
              </label>
            )}
            <textarea
              aria-label="PromQL"
              spellCheck={false}
              className="query-code"
              value={q.query}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.stopPropagation()
                  void run()
                }
              }}
              onChange={(e) => edit({ ...q, query: e.target.value, metric: '', labels: {} })}
            />
            {q.metric && (
              <LabelFilter
                key={q.metric}
                draft={q}
                tab={tab}
                busy={busy}
                select={(draft) => void run(draft)}
              />
            )}
          </div>
          {error && (
            <p role="alert" className="inline-error">
              {error}
            </p>
          )}
          {!result || !grid ? (
            <Empty
              icon={ChartSpline}
              title={tr('查看指标变化')}
              description={tr('选择左侧指标，或输入 PromQL 并运行。')}
            >
              <Button small tone="soft" disabled={busy} onClick={() => run(selectMetric(q, 'up'))}>
                {tr('查看采集目标状态')}
              </Button>
              <small>{tr('Ctrl + Enter 执行 · 只读查询')}</small>
            </Empty>
          ) : (
            <>
              <div className="explorer-strip result-tools metric-results">
                <div className="segment">
                  <button
                    className={cx(mode === 'chart' && 'active')}
                    disabled={!hasChart}
                    onClick={() => setMode('chart')}
                  >
                    <ChartSpline size={14} />
                    {tr('趋势图')}
                  </button>
                  <button className={cx(mode === 'grid' && 'active')} onClick={() => setMode('grid')}>
                    <Table2 size={14} />
                    {tr('表格')}
                  </button>
                </div>
                <small>
                  {tr('{0} 个样本', grid.rows.length)} · {result.duration} ms
                </small>
                {(changed || error) && (
                  <small className="changed-query">{error ? tr('上次成功的结果') : tr('查询已更改')}</small>
                )}
                <span className="grow" />
                <Button
                  small
                  icon={Download}
                  tone="ghost"
                  disabled={busy || !grid.rows.length || !!error || changed}
                  onClick={() =>
                    openModal({
                      kind: 'export',
                      profile: id,
                      fields: grid.fields,
                      rows: grid.rows,
                      name: 'prometheus_result',
                    })
                  }
                >
                  {tr('导出结果')}
                </Button>
              </div>
              {(result.limited || !!result.warnings.length) && (
                <div className="metric-warnings" role="status">
                  {result.limited && (
                    <div>{tr('仅显示并导出前 {0} 条序列，请缩小范围以获取完整结果。', seriesLimit)}</div>
                  )}
                  {result.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              )}
              {!grid.rows.length ? (
                <Empty
                  icon={Search}
                  title={tr('未返回样本')}
                  description={tr('请检查指标名、标签和查询时间。')}
                />
              ) : mode === 'chart' && hasChart ? (
                <MetricChart key={applied?.query} result={result} />
              ) : (
                <DataGrid key={revision} grid={grid} name="prometheus_result" profile={id} />
              )}
              <div className="metric-foot">
                <small>
                  {tr('{0} 条序列', result.series.length)}
                  {result.step ? ' · ' + tr('步长 {0} 秒', result.step) : ''}
                </small>
                <small>
                  {tr('截至 {0}', new Date(result.end * 1000).toLocaleString(language(), { hour12: false }))}
                </small>
              </div>
            </>
          )}
        </section>
      </div>
    </InspectorFrame>
  )
}
