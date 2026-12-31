import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { tr, rowCount } from '../../../shared/i18n'
import type { ReportData } from '../../../shared/workspace'
import { chartValues } from '../../../shared/reports'
import { Button, cx } from '../../primitives'
import './reports.css'

export function ResultTable({ data, compact = false }: { data: ReportData; compact?: boolean }) {
  const [page, move] = useState(0)
  const size = compact ? 4 : 50
  const end = Math.max(0, Math.ceil(data.rows.length / size) - 1)
  const pos = Math.min(page, end)
  const width = compact ? 3 : data.fields.length
  return (
    <div className="report-data">
      <div className={cx('report-table', compact && 'compact')}>
        <table>
          <thead>
            <tr>
              {data.fields.slice(0, width).map((name, i) => (
                <th title={name} key={i}>
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.slice(pos * size, (pos + 1) * size).map((row, i) => (
              <tr key={i}>
                {row.slice(0, width).map((v, k) => (
                  <td key={k} className={cx(v === null && 'muted')}>
                    {compact ? String(v ?? 'NULL').slice(0, 80) : String(v ?? 'NULL')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!compact && end > 0 && (
        <div className="report-info">
          <span className="grow">{rowCount(data.rows.length)}</span>
          <Button
            small
            icon={ChevronLeft}
            title={tr('上一页')}
            disabled={!pos}
            onClick={() => move(pos - 1)}
          />
          {pos + 1} / {end + 1}
          <Button
            small
            icon={ChevronRight}
            title={tr('下一页')}
            disabled={pos === end}
            onClick={() => move(pos + 1)}
          />
        </div>
      )}
    </div>
  )
}
export function Preview({ data, compact = false }: { data: ReportData; compact?: boolean }) {
  if (data.chart === 'table') return <ResultTable data={data} compact={compact} />
  const points = chartValues(data)
  if (!points.length) return <p className="muted">{tr('请选择包含数值的字段。')}</p>
  if (data.chart === 'metric')
    return (
      <div className="report-metric">
        <strong title={points[0].display}>{points[0].display}</strong>
        <span className="truncate">
          {data.fields[data.metric]} · {points[0].label}
        </span>
      </div>
    )
  const max = Math.max(...points.map((p) => Math.abs(p.value))) || 1
  const minY = Math.min(0, ...points.map((p) => p.value / max)),
    maxY = Math.max(0, ...points.map((p) => p.value / max))
  const y = (v: number) => 126 - ((v / max - minY) / (maxY - minY || 1)) * 110
  const step = 456 / points.length
  const x = (i: number) => 12 + step * (i + 0.5)
  const w = Math.min(45, step * 0.72)
  return (
    <div className="report-plot">
      <div className="truncate">
        {data.fields[data.metric]} · {tr('最多显示 60 项')}
      </div>
      <svg viewBox="0 0 480 146" role="img" aria-label={data.title}>
        <line x1="12" x2="468" y1={y(0)} y2={y(0)} stroke="var(--line)" strokeWidth={1.6} />
        {data.chart === 'line' && (
          <polyline
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.6"
            strokeLinejoin="round"
            points={points.map((p, i) => [x(i), y(p.value)].join(',')).join(' ')}
          />
        )}
        {points.map((p, i) => {
          const title = p.label + ' · ' + p.display
          return (
            <g key={i} fill={p.value < 0 ? 'var(--red)' : 'var(--accent)'}>
              <title>{title}</title>
              {data.chart === 'bar' ? (
                <rect
                  x={x(i) - w / 2}
                  y={Math.min(y(0), y(p.value))}
                  width={w}
                  height={Math.max(0.7, Math.abs(y(0) - y(p.value)))}
                  rx={Math.min(w / 4, 3)}
                />
              ) : (
                <circle cx={x(i)} cy={y(p.value)} r="3.1" />
              )}
              {points.length <= 7 && (
                <text
                  x={x(i)}
                  y={y(p.value) + (p.value < 0 ? 14 : -6)}
                  textAnchor="middle"
                  fill="currentColor"
                  fontSize={11}
                >
                  {p.display.slice(0, 10)}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      <div className="report-axis">
        {[
          points[0],
          ...(points.length > 2 ? [points[Math.floor((points.length - 1) / 2)]] : []),
          ...(points.length > 1 ? [points.at(-1)!] : []),
        ].map((p, i) => (
          <span className="truncate" key={i}>
            {p.label}
          </span>
        ))}
      </div>
    </div>
  )
}
