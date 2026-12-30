import { useEffect, useMemo, useRef, useState } from 'react'
import { ChartSpline } from 'lucide-react'
import { language, tr } from '../../../shared/i18n'
import { labelText, type MetricResult, type MetricSeries } from '../../../shared/explore/metrics'
import { metricKey, metricScale } from './metricScale'
import { Empty } from '../../primitives'
const palette = [
  'var(--accent)',
  'var(--green)',
  'var(--orange)',
  '#bb74d6',
  '#079ab0',
  '#cb697f',
  '#859b36',
  '#8d84ef',
  '#c38b34',
  '#009783',
  '#bf5bbd',
  '#788998',
]
type Sample = { time: number; value: number; raw: string }
const color = (i: number) => palette[i % palette.length]
function samples({ points }: MetricSeries): Sample[] {
  return points.flatMap(([time, raw, kind]) => {
    const value = Number(raw)
    return kind || !raw || !Number.isFinite(value) ? [] : [{ time, value, raw }]
  })
}
const compact = (v: number) =>
  v !== 0 && (Math.abs(v) >= 1e6 || Math.abs(v) < 1e-3)
    ? v.toExponential(2)
    : String(Number(v.toPrecision(5)))
function closest(points: Sample[], t: number) {
  if (!points.length) return
  let a = 0,
    b = points.length - 1
  while (a < b) {
    const mid = (a + b) >> 1
    if (points[mid].time < t) a = mid + 1
    else b = mid
  }
  return a > 0 && Math.abs(points[a - 1].time - t) < Math.abs(points[a].time - t) ? points[a - 1] : points[a]
}

export default function MetricChart({ result }: { result: MetricResult }) {
  const plot = useRef<HTMLDivElement>(null)
  const [{ width, height }, resize] = useState({ width: 640, height: 260 })
  const [only, isolate] = useState<string>()
  const [cursor, hover] = useState<number>()
  const lang = language()
  const series = useMemo(
    () =>
      result.series.map((s, i) => ({
        id: metricKey(s.labels),
        points: samples(s),
        name: labelText(s.labels) || tr('序列 {0}', i + 1),
        index: i,
      })),
    [result, lang],
  )
  const focused = series.find((s) => s.id === only && s.points.length)
  const selected = useMemo(
    () => (focused ? [focused] : series.filter((s) => s.points.length > 0).slice(0, palette.length)),
    [series, focused],
  )
  useEffect(() => {
    if (only !== undefined && !focused) isolate(undefined)
  }, [focused, only])
  useEffect(() => hover(undefined), [result])
  const visible = selected.some((s) => s.points.length)
  useEffect(() => {
    if (!plot.current || !visible) return
    const observer = new ResizeObserver(
      ([
        {
          contentRect: { width, height },
        },
      ]) => {
        if (width && height) resize({ width: Math.floor(width), height: Math.floor(height) })
      },
    )
    observer.observe(plot.current)
    return () => observer.disconnect()
  }, [visible])
  const { start, end, step } = result
  const lines = useMemo(() => {
    let min = Infinity,
      max = -Infinity
    for (const current of selected)
      for (const { value } of current.points) {
        min = Math.min(min, value)
        max = Math.max(max, value)
      }
    const axis = metricScale(min, max, height > 230 ? 5 : 3)
    const longest = Math.max(...axis.labels.map((r) => r.label.length))
    const left = Math.min(width * 0.48, Math.max(56, 14 + 7 * longest)),
      right = width - 18,
      top = 17,
      bottom = height - 31
    const x = (time: number) => left + ((right - left) * (time - start)) / (end - start)
    const y = (value: number) => bottom - (bottom - top) * axis.fraction(value)
    const count = Math.max(1, Math.min(8, Math.floor((right - left) / (end - start >= 86400 ? 100 : 77))))
    const format = new Intl.DateTimeFormat(
      lang,
      end - start >= 86400
        ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
        : { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' },
    )
    const ticks = Array.from({ length: count + 1 }, (_, i) => {
      const t = start + ((end - start) * i) / count
      return { x: x(t), label: format.format(t * 1000) }
    })
    const rows = axis.labels.map(({ value, label }) => ({ y: y(value), label }))
    const paths = selected.map(({ points, index }) => {
      const dots: Sample[] = []
      const d = points
        .map((p, i) => {
          const gap = i === 0 || p.time - points[i - 1].time > 1.5 * step
          if (gap && (!points[i + 1] || points[i + 1].time - p.time > 1.5 * step)) dots.push(p)
          return (gap ? 'M' : 'L') + x(p.time).toFixed(2) + ' ' + y(p.value).toFixed(2)
        })
        .join(' ')
      return { index, d, dots }
    })
    return { top, bottom, left, right, x, y, paths, ticks, rows }
  }, [width, height, selected, start, end, step, lang])
  const { top, bottom, left, right, x, y, paths, ticks, rows } = lines
  const time = cursor === undefined ? undefined : Math.min(end, Math.max(start, cursor))
  const details =
    time === undefined
      ? []
      : selected.flatMap(({ points, name, index }) => {
          const p = closest(points, time)
          return p && Math.abs(time - p.time) <= step * 0.55 ? [{ ...p, name, index }] : []
        })
  const at = details[0]?.time ?? time
  const inView = series.filter((s) => s.points.length).length
  const missed = series.reduce((n, s) => n + result.series[s.index].points.length - s.points.length, 0)
  return (
    <div className="metrics-chart">
      {visible ? (
        <div className="metric-plot" ref={plot}>
          <svg
            width={width}
            height={height}
            role="img"
            tabIndex={0}
            aria-label={tr('趋势图，使用左右方向键查看样本')}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault()
                hover(Math.max(start, Math.min(end, (time ?? end) + (e.key === 'ArrowLeft' ? -step : step))))
              }
              if (e.key === 'Escape') hover(undefined)
            }}
            onMouseMove={(e) => {
              const px = e.clientX - e.currentTarget.getBoundingClientRect().left
              hover(
                px < left || px > right
                  ? undefined
                  : start + Math.round((((px - left) / (right - left)) * (end - start)) / step) * step,
              )
            }}
            onMouseLeave={() => hover(undefined)}
            onBlur={() => hover(undefined)}
          >
            <line x1={left} x2={right} y1={bottom} y2={bottom} stroke="var(--line)" />
            {rows.map((r, i) => (
              <g key={i}>
                <line x1={left} x2={right} y1={r.y} y2={r.y} stroke="var(--line)" strokeDasharray="3 3" />
                <text className="metric-y" x={left - 9} y={r.y + 4} textAnchor="end">
                  {r.label}
                </text>
              </g>
            ))}
            {ticks.map((t, i) => (
              <text
                key={i}
                x={t.x}
                y={bottom + 21}
                textAnchor={i === ticks.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'}
              >
                {t.label}
              </text>
            ))}
            {paths.map(({ index, d, dots }) => (
              <g key={index}>
                <path
                  d={d}
                  fill="none"
                  stroke={color(index)}
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {dots.map((p, i) => (
                  <circle key={i} cx={x(p.time)} cy={y(p.value)} r={3} fill={color(index)} />
                ))}
              </g>
            ))}
            {at !== undefined && (
              <line x1={x(at)} x2={x(at)} y1={top} y2={bottom} stroke="var(--muted)" strokeDasharray="4 3" />
            )}
            {details.map(({ time, value, index }) => (
              <circle
                key={index}
                cx={x(time)}
                cy={y(value)}
                r="4"
                fill={color(index)}
                stroke="var(--surface)"
                strokeWidth="1.5"
              />
            ))}
          </svg>
          {at !== undefined && (
            <div
              role="status"
              className="metric-tooltip"
              style={x(at) > width / 2 ? { left: 8 } : { right: 8 }}
            >
              <strong>{new Date(at * 1000).toLocaleString(lang, { hour12: false })}</strong>
              {details.length ? (
                details.slice(0, 8).map(({ index, name, raw }) => (
                  <div key={index}>
                    <i style={{ background: color(index) }} />
                    <span className="truncate">{name}</span>
                    <b>{raw}</b>
                  </div>
                ))
              ) : (
                <small>{tr('此时没有样本')}</small>
              )}
              {details.length > 8 && <small>+{details.length - 8}</small>}
            </div>
          )}
        </div>
      ) : (
        <Empty
          icon={ChartSpline}
          title={tr('没有可绘制的数值样本')}
          description={tr('请查看表格，或调整查询和时间范围。')}
        />
      )}
      <div className="metric-legend">
        {series.map(({ points, name, index, id }) => (
          <button
            key={id}
            disabled={!points.length}
            title={name}
            aria-pressed={focused?.id === id}
            onClick={() => {
              isolate(id === only ? undefined : id)
              hover(undefined)
            }}
          >
            <i style={{ background: color(index) }} />
            <span className="truncate">{name}</span>
            {points.length > 0 && <b>{compact(points.at(-1)!.value)}</b>}
          </button>
        ))}
      </div>
      <div className="metric-caption">
        <small>
          {focused
            ? tr('再次点击图例恢复全部曲线')
            : inView > palette.length
              ? tr('图中显示前 {0} 条曲线，点击图例可单独查看。', palette.length)
              : tr('点击图例可单独查看曲线')}
        </small>
        {missed > 0 && <small>{tr('{0} 个非数值样本仅在表格中显示', missed)}</small>}
      </div>
    </div>
  )
}
