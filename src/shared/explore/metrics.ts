import type { Grid } from '../model'
import { tr } from '../i18n'

export const metricLimit = 5000
export const labelLimit = 250
export const seriesLimit = 100
export const maxMetricPoints = 25000
export const rangeSteps = 240
export const metricRanges = [0, 300, 900, 3600, 21600, 86400, 604800, 2592000] as const
export const validLabel = /^[a-zA-Z_][a-zA-Z0-9_]*$/
export interface MetricList {
  names: string[]
  limited: boolean
}
export interface MetricQuery {
  query: string
  seconds: number
  end?: number
}
export type MetricPoint = [timestamp: number, value: string, kind?: 'histogram']
export interface MetricSeries {
  labels: Record<string, string>
  points: MetricPoint[]
}
export interface MetricResult {
  type: 'matrix' | 'vector' | 'scalar' | 'string'
  series: MetricSeries[]
  start: number
  end: number
  step: number
  duration: number
  warnings: string[]
  limited: boolean
}
export function metricSelector(name: string, labels: Record<string, string> = {}) {
  const filters = Object.entries(labels)
    .filter(([k]) => k !== '__name__')
    .map(([k, v]) => (validLabel.test(k) ? k : JSON.stringify(k)) + '=' + JSON.stringify(v))
  // Quoting __name__ also handles UTF-8, reserved keywords, colons and
  // punctuation without ever interpolating a name as a PromQL expression.
  if (
    !/^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(name) ||
    /^(?:bool|on|ignoring|group_left|group_right|offset|by|without|and|or|unless|inf|nan|atan2|start|end)$/i.test(
      name,
    )
  )
    return '{__name__=' + JSON.stringify(name) + (filters.length ? ', ' + filters.join(', ') : '') + '}'
  return name + (filters.length ? '{' + filters.join(', ') + '}' : '')
}
export function labelText(labels: Record<string, string>) {
  const name = labels.__name__ || ''
  const items = Object.entries(labels)
    .filter(([key]) => key !== '__name__')
    .map(([key, value]) => key + '=' + JSON.stringify(value))
  return name + (items.length ? '{' + items.join(', ') + '}' : '')
}
export function metricRange(seconds: number) {
  switch (seconds) {
    case 0:
      return tr('即时查询')
    case 300:
      return tr('近 5 分钟')
    case 900:
      return tr('近 15 分钟')
    case 3600:
      return tr('近 1 小时')
    case 21600:
      return tr('近 6 小时')
    case 86400:
      return tr('近 24 小时')
    case 604800:
      return tr('近 7 天')
    default:
      return tr('近 30 天')
  }
}
export function metricGrid(result: MetricResult): Grid {
  const rows: Grid['rows'] = []
  for (const s of result.series) {
    const key = labelText(s.labels)
    for (const [time, value, type] of s.points)
      rows.push([
        new Date(time * 1000).toISOString(),
        value,
        key,
        type ?? (result.type === 'string' ? 'string' : 'float'),
      ])
  }
  // Use stable column names so changing the UI language does not alter exports.
  return {
    fields: ['time_utc', 'value', 'series', 'type'].map((name) => ({ name, type: 'TEXT' })),
    rows,
    affected: 0,
    more: result.limited,
  }
}

export function metricPrefix(path: string) {
  const prefix = path.trim().replace(/\/$/, '')
  if (
    prefix &&
    (!/^\/[A-Za-z0-9_.~-]+(?:\/[A-Za-z0-9_.~-]+)*$/.test(prefix) ||
      prefix.split('/').some((p) => p === '.' || p === '..'))
  )
    throw Error(tr('请填写以 / 开头的 Prometheus 路径前缀，例如 /prometheus。'))
  return prefix
}
