import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { tr } from '../../../shared/i18n'
import { MAX_BYTES, type Catalog, type Params } from '../../../shared/model'
import {
  metricLimit,
  labelLimit,
  seriesLimit,
  rangeSteps,
  maxMetricPoints,
  validLabel,
  metricPrefix,
  labelText,
  type MetricResult,
  type MetricPoint,
  type MetricList,
  type MetricSeries,
} from '../../../shared/explore/metrics'
import { InspectorDriver } from '../base'

type Envelope = { status?: unknown; data?: unknown; error?: unknown; warnings?: unknown; infos?: unknown }
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const invalid = (): never => {
  throw Error(tr('Prometheus 返回的数据格式不正确。请检查服务类型、路径和版本。'))
}
const tooBig = (): never => {
  throw Error(tr('指标结果过大。请缩短时间范围、聚合数据或添加标签条件。'))
}

function sample(pair: unknown, histogram = false): MetricPoint {
  if (
    !Array.isArray(pair) ||
    pair.length !== 2 ||
    !Number.isFinite(pair[0]) ||
    Math.abs(pair[0]) > 253402300799
  )
    return invalid()
  if (histogram) {
    if (!object(pair[1])) return invalid()
    return [pair[0], JSON.stringify(pair[1]), 'histogram']
  }
  if (typeof pair[1] !== 'string') return invalid()
  return [pair[0], pair[1]]
}

export function parseMetrics(data: unknown): Pick<MetricResult, 'type' | 'series' | 'limited'> {
  if (!object(data) || !Array.isArray(data.result)) return invalid()
  const { resultType: type, result } = data
  if (type === 'scalar' || type === 'string')
    return { type, series: [{ labels: {}, points: [sample(result)] }], limited: false }
  if (type !== 'matrix' && type !== 'vector') return invalid()
  const series: MetricSeries[] = []
  let total = 0,
    bytes = 0
  for (const row of result.slice(0, seriesLimit)) {
    if (!object(row) || !object(row.metric) || !Object.values(row.metric).every((v) => typeof v === 'string'))
      return invalid()
    const labels = row.metric as Record<string, string>
    const points: MetricPoint[] = []
    if (type === 'vector') {
      if (row.histogram !== undefined) points.push(sample(row.histogram, true))
      else points.push(sample(row.value))
    } else {
      if (row.values === undefined && row.histograms === undefined) return invalid()
      for (const key of ['values', 'histograms'] as const) {
        const values = row[key]
        if (values === undefined) continue
        if (!Array.isArray(values)) return invalid()
        if (total + points.length + values.length > maxMetricPoints) return tooBig()
        for (const pair of values) points.push(sample(pair, key === 'histograms'))
      }
      points.sort((a, b) => a[0] - b[0])
    }
    total += points.length
    // The table and CSV repeat the label set on every row. Bound its expanded
    // size as well as the HTTP payload to keep the renderer responsive.
    bytes += (Buffer.byteLength(JSON.stringify(labelText(labels))) + 70) * points.length
    for (const p of points) bytes += Buffer.byteLength(JSON.stringify(p[1]))
    if (total > maxMetricPoints || bytes > MAX_BYTES * 0.75) return tooBig()
    series.push({ labels, points })
  }
  return { type, series, limited: result.length > seriesLimit }
}

function list(data: unknown, limit: number): MetricList {
  if (!Array.isArray(data) || !data.every((item) => typeof item === 'string')) return invalid()
  return { names: data.slice(0, limit), limited: data.length > limit }
}
export class PrometheusDriver extends InspectorDriver {
  private active?: AbortController
  private get auth() {
    const p = this.profile
    if (!p.user && !this.password) return
    if (!p.tls && !['127.0.0.1', '::1'].includes(p.host))
      throw Error(tr('通过网络发送 Prometheus 凭据前请开启 HTTPS。'))
    if (p.user) return 'Basic ' + Buffer.from(p.user + ':' + this.password).toString('base64')
    if (!/^[\x21-\x7E]+$/.test(this.password)) throw Error(tr('请填写有效的 Bearer 令牌。'))
    return 'Bearer ' + this.password
  }
  private async call(path: string, params: Record<string, string>, post = false): Promise<Envelope> {
    const p = this.profile
    const authorization = this.auth
    const encoded = new URLSearchParams(params).toString()
    const url = metricPrefix(p.database) + '/api/v1/' + path + (post ? '' : '?' + encoded)
    const controller = new AbortController()
    this.active = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    try {
      const request = p.tls ? httpsRequest : httpRequest
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const req = request(
          {
            hostname: p.host,
            port: p.port,
            method: post ? 'POST' : 'GET',
            path: url,
            signal,
            ...(p.tls
              ? {
                  ca: p.ca || undefined,
                  servername: isIP(p.host) ? undefined : p.host,
                  rejectUnauthorized: true,
                }
              : {}),
            headers: {
              Accept: 'application/json',
              'User-Agent': 'DBSail',
              ...(authorization ? { Authorization: authorization } : {}),
              ...(post
                ? {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Content-Length': Buffer.byteLength(encoded),
                  }
                : {}),
            },
          },
          resolve,
        )
        req.once('error', reject)
        req.end(post ? encoded : undefined)
      })
      const status = response.statusCode ?? 0
      if (status === 401 || status === 403) {
        response.destroy()
        throw Error(tr('Prometheus 拒绝了请求。请检查账号、密码或令牌及读取权限。'))
      }
      if (status >= 300 && status < 400) {
        response.destroy()
        throw Error(tr('服务要求重定向。请直接填写最终的 Prometheus 地址和路径。'))
      }
      const chunks: Buffer[] = []
      let bytes = 0
      for await (const chunk of response) {
        bytes += chunk.length
        if (bytes > MAX_BYTES / 2) return tooBig()
        chunks.push(chunk)
      }
      let raw: unknown
      try {
        raw = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        throw Error(tr('服务未返回有效的 JSON，请检查 HTTP 端口和 TLS 设置。'))
      }
      if (!object(raw)) return invalid()
      if (status < 200 || status >= 300 || raw.status === 'error') {
        let reason = typeof raw.error === 'string' ? raw.error : ''
        if (authorization) reason = reason.replaceAll(authorization, '***')
        if (this.password) reason = reason.replaceAll(this.password, '***')
        throw Error(tr('Prometheus 请求失败（HTTP {0}）{1}', status, reason.slice(0, 700)))
      }
      if (raw.status !== 'success') return invalid()
      return raw
    } catch (error) {
      if (controller.signal.aborted) throw Error(tr('操作已取消'))
      if (signal.aborted) throw Error(tr('指标查询超时，请缩小时间范围或添加标签条件。'))
      throw error
    } finally {
      if (this.active === controller) this.active = undefined
    }
  }
  async open(testOnly = false) {
    if (testOnly) await this.names(1)
  }
  async probe() {
    return { version: 'Prometheus HTTP API v1', databases: [], schemas: [] }
  }
  async cancel() {
    this.active?.abort()
  }
  async close() {
    await this.cancel()
  }
  private async names(limit: number) {
    const response = await this.call('label/__name__/values', { limit: String(limit + 1) })
    return list(response.data, limit)
  }
  async catalog(): Promise<Catalog> {
    return {
      version: 'Prometheus HTTP API v1',
      database: this.profile.database,
      schema: '',
      tables: [],
      metrics: await this.names(metricLimit),
    }
  }
  async labels({ metric, label }: Params<'metricLabels'>) {
    if (label !== undefined && !validLabel.test(label)) return invalid()
    const path = label ? 'label/' + label + '/values' : 'labels'
    const res = await this.call(path, {
      'match[]': '{__name__=' + JSON.stringify(metric) + '}',
      limit: String(labelLimit + 1),
    })
    const result = list(res.data, labelLimit)
    if (!label) result.names = result.names.filter((k) => validLabel.test(k) && k !== '__name__')
    return result
  }
  async metrics({ query, seconds, end: fixedEnd }: Params<'metricQuery'>): Promise<MetricResult> {
    const end = fixedEnd ?? Date.now() / 1000
    const started = performance.now()
    const start = end - seconds,
      step = seconds ? Math.max(1, Math.ceil(seconds / rangeSteps)) : 0
    const response = await this.call(
      seconds ? 'query_range' : 'query',
      {
        query,
        timeout: '25s',
        limit: String(seriesLimit + 1),
        ...(seconds
          ? { start: String(start), end: String(end), step: String(step) }
          : fixedEnd === undefined
            ? {}
            : { time: String(end) }),
      },
      true,
    )
    const result = parseMetrics(response.data)
    const warnings = [response.warnings, response.infos]
      .flatMap((w) => (Array.isArray(w) ? w.filter((s): s is string => typeof s === 'string') : []))
      .slice(0, 10)
      .map((s) => s.slice(0, 700))
    return { ...result, start, end, step, warnings, duration: Math.round(performance.now() - started) }
  }
}
