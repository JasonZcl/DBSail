import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { metricKey, metricScale } from '../../src/ui/explore/metrics/metricScale'
import { blankProfile, canSwitchDatabase, isNonSql } from '../../src/shared/model'
import {
  labelText,
  metricGrid,
  metricPrefix,
  metricSelector,
  rangeSteps,
  seriesLimit,
} from '../../src/shared/explore/metrics'
import { parseMetrics, PrometheusDriver } from '../../src/server/drivers/explore/prometheus'
import { validate } from '../../src/server/validation'
import { workspace } from '../fixtures/liveWorkspace'
import { prometheus } from '../fixtures/instances'

const profile = blankProfile('prometheus')

test('Chart tick labels distinguish near-equal large readings without digit noise or overflow', () => {
  for (const [min, max] of [
    [-0.999977, 0.999981],
    [0.1, 0.6],
    [1e9 - 0.05, 1e9 + 0.05],
    [1, 1 + Number.EPSILON],
    [1e-20, 1.1e-20],
    [-Number.MAX_VALUE, Number.MAX_VALUE],
    [0, Number.MIN_VALUE],
    [Number.MAX_VALUE, Number.MAX_VALUE],
    [0, 0],
    [1, 1],
  ]) {
    const { fraction, labels } = metricScale(min, max, 5)
    assert.ok(labels.length >= 2 && labels.length <= 10)
    assert.equal(new Set(labels.map((v) => v.label)).size, labels.length)
    assert.ok(fraction(min) >= 0 && fraction(max) <= 1)
    if (min !== max) assert.ok(fraction(max) > fraction(min))
    for (const [index, { value, label }] of labels.entries()) {
      assert.equal(Number(label), value)
      assert.ok(fraction(value) >= 0 && fraction(value) <= 1)
      if (index) assert.ok(value > labels[index - 1].value)
    }
  }
  assert.deepEqual(
    metricScale(-0.999977, 0.999981, 5).labels.map((v) => v.label),
    ['-1', '-0.5', '0', '0.5', '1'],
  )
  assert.ok(metricScale(0.1, 0.6, 5).labels.some((v) => v.label === '0.3'))
})

test('Metric series identity survives label order changes and distinguishes embedded punctuation', () => {
  assert.equal(metricKey({ job: 'db', region: 'north' }), metricKey({ region: 'north', job: 'db' }))
  assert.notEqual(metricKey({ job: 'db', region: 'north' }), metricKey({ job: 'db,region=north' }))
  assert.notEqual(metricKey({ job: 'db' }), metricKey({ job: 'DB' }))
})
test('Prometheus validates path segments and escapes names and label values', () => {
  assert.ok(isNonSql(profile.engine) && profile.readOnly)
  assert.equal(canSwitchDatabase(profile.engine), false)
  assert.equal(profile.port, 9090)
  assert.equal(metricPrefix('/prom/a-1/'), '/prom/a-1')
  assert.equal(metricPrefix('/'), '')
  for (const path of [
    'https://example.org',
    '//host',
    '/./nested',
    '/a/..',
    '/x/%2e',
    '/ab?x=1',
    '/bad#href',
    '/a\\b',
  ])
    assert.throws(() => metricPrefix(path), path)
  assert.equal(metricSelector('up', { job: 'qa"lab\n1' }), 'up{job="qa\\"lab\\n1"}')
  assert.equal(metricSelector('on'), '{__name__="on"}')
  assert.equal(metricSelector('进程:总量', { job: 'web' }), '{__name__="进程:总量", job="web"}')
  assert.equal(labelText({ __name__: 'requests', env: 'test' }), 'requests{env="test"}')
  assert.throws(() => validate('metricLabels', { id: 'x', label: 'a/b', metric: 'up' }))
  for (const seconds of [-1, 5, 60000000])
    assert.throws(() => validate('metricQuery', { id: 'x', query: 'up', seconds }))
  assert.throws(() => validate('metricQuery', { id: 'x', query: ' ', seconds: 0 }))
  assert.throws(() => validate('metricQuery', { id: 'x', query: 'up', seconds: 300, path: '/other' }))
})
test('Prometheus handles scalar, string, mixed histogram, missing and non-finite samples', () => {
  const histogram = { count: '2', sum: '12.345', buckets: [[1, '3', '4', '2']] }
  const result = parseMetrics({
    resultType: 'matrix',
    result: [
      {
        metric: { __name__: 'requests' },
        values: [
          [120, '+Inf'],
          [60, '9007199254740993'],
          [150, 'NaN'],
        ],
        histograms: [[90, histogram]],
      },
    ],
  })
  const grid = metricGrid({ ...result, start: 0, end: 150, step: 30, duration: 0, warnings: [] })
  assert.deepEqual(grid.rows[0], ['1970-01-01T00:01:00.000Z', '9007199254740993', 'requests', 'float'])
  assert.deepEqual(grid.rows[1].slice(1), [JSON.stringify(histogram), 'requests', 'histogram'])
  assert.equal(grid.rows[2][1], '+Inf')
  assert.equal(grid.rows[3][1], 'NaN')
  assert.equal(
    parseMetrics({ resultType: 'vector', result: [{ metric: {}, histogram: [90, histogram] }] }).series[0]
      .points[0][2],
    'histogram',
  )
  assert.deepEqual(parseMetrics({ resultType: 'scalar', result: [0, '-1.5'] }).series[0].points, [
    [0, '-1.5'],
  ])
  assert.deepEqual(parseMetrics({ resultType: 'string', result: [0, '原始值'] }).series[0].points, [
    [0, '原始值'],
  ])
  const many = parseMetrics({
    resultType: 'vector',
    result: Array(110).fill({ metric: {}, value: [0, '1'] }),
  })
  assert.ok(many.limited)
  assert.equal(many.series.length, seriesLimit)
  for (const bad of [
    {},
    { resultType: 'unknown', result: [] },
    { resultType: 'matrix', result: [{ metric: {}, values: [[Infinity, 'x']] }] },
    { resultType: 'scalar', result: [0, 3] },
  ]) {
    assert.throws(() => parseMetrics(bad))
  }
  assert.throws(() =>
    parseMetrics({ resultType: 'matrix', result: [{ metric: {}, values: Array(30000).fill([1, '0']) }] }),
  )
  assert.throws(() =>
    parseMetrics({
      resultType: 'matrix',
      result: [{ metric: { large: 'x'.repeat(2048) }, values: Array(10000).fill([1, '0']) }],
    }),
  )
})

test('Prometheus worker uses constrained routes, honors TLS credentials, reports warnings and never follows redirects', async (t) => {
  const requests: { url: string; method: string; body: URLSearchParams; auth?: string }[] = []
  let redirected = false
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const data of req) text += data
    const body = new URLSearchParams(text)
    const url = new URL(req.url!, 'http://127.0.0.1')
    requests.push({ url: req.url!, method: req.method!, body, auth: req.headers.authorization })
    const send = (data: unknown) =>
      res.end(JSON.stringify({ status: 'success', data, warnings: ['warning'], infos: ['info'] }))
    if (url.pathname === '/lab/api/v1/label/__name__/values') return send(['up', 'down'])
    if (url.pathname === '/lab/api/v1/labels') return send(['__name__', 'job', 'instance'])
    if (url.pathname === '/lab/api/v1/label/job/values') return send(['dbsail', 'test'])
    if (body.get('query') === 'redirect') {
      res.writeHead(302, { location: '/bypass' })
      res.end()
      return
    }
    if (url.pathname === '/bypass') redirected = true
    if (body.get('query') === 'invalid') {
      res.writeHead(422)
      res.end(JSON.stringify({ status: 'error', error: 'unknown metric' }))
      return
    }
    if (url.pathname === '/lab/api/v1/query_range')
      return send({
        resultType: 'matrix',
        result: [
          {
            metric: { job: 'dbsail' },
            values: [
              [1, '1'],
              [2, '2'],
            ],
          },
        ],
      })
    if (url.pathname === '/lab/api/v1/query') return send({ resultType: 'scalar', result: [1, '3'] })
    res.writeHead(404)
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const { run, close } = workspace()
  t.after(close)
  const p = { ...profile, port: address.port, name: 'metrics', database: '/lab/', readOnly: false }
  const creds = { profile: p, password: 'temporary-token' }
  await run('test', creds)
  const { id, readOnly } = await run('save', creds)
  assert.equal(readOnly, true)
  const cat = await run('connect', { id })
  assert.deepEqual(cat.metrics?.names, ['up', 'down'])
  assert.deepEqual((await run('metricLabels', { id, metric: 'up' })).names, ['job', 'instance'])
  assert.deepEqual((await run('metricLabels', { id, metric: 'up', label: 'job' })).names, ['dbsail', 'test'])
  assert.ok(requests.at(-1)?.url.startsWith('/lab/api/v1/label/job/values?'))
  assert.equal(
    new URL(requests.at(-1)!.url, 'http://127.0.0.1').searchParams.get('match[]'),
    '{__name__="up"}',
  )
  const query = 'rate(api_calls_total{status="ok"}[5m]) + 1'
  const result = await run('metricQuery', { id, query, seconds: 3600, end: 7200 })
  assert.equal(result.step, 3600 / rangeSteps)
  assert.deepEqual(result.warnings, ['warning', 'info'])
  const last = requests.at(-1)!
  assert.equal(last.method, 'POST')
  assert.equal(last.url, '/lab/api/v1/query_range')
  assert.equal(last.body.get('start'), '3600')
  assert.equal(last.body.get('end'), '7200')
  assert.equal(last.body.get('query'), query)
  assert.equal(last.body.get('limit'), String(seriesLimit + 1))
  await run('metricQuery', { id, query: '1+2', seconds: 0 })
  assert.equal(requests.at(-1)?.url, '/lab/api/v1/query')
  assert.equal(requests.at(-1)?.body.has('time'), false)
  assert.ok(requests.every((r) => r.auth === 'Bearer temporary-token'))
  await assert.rejects(run('metricQuery', { id, query: 'redirect', seconds: 0 }), /重定向/)
  assert.equal(redirected, false)
  await assert.rejects(run('metricQuery', { id, query: 'invalid', seconds: 0 }), /unknown metric/)
  await assert.rejects(run('execute', { id, sql: 'select 1', maxRows: 50 }), /SQL/)
  await assert.rejects(run('transaction', { id, action: 'begin' }), /只读/)
  await assert.rejects(run('save', { profile: { ...p, user: 'bad:name' } }))
  await assert.rejects(run('save', { profile: { ...p, database: '/a/..' } }))
  await assert.rejects(run('save', { profile: { ...p, host: 'https://bad' } }))
  await run('test', { profile: { ...p, user: 'sail' }, password: 'secret' })
  assert.equal(requests.at(-1)?.auth, 'Basic ' + Buffer.from('sail:secret').toString('base64'))
  await assert.rejects(
    new PrometheusDriver({ ...p, host: 'example.invalid' }, 'fake-token').open(true),
    /HTTPS/,
  )
})
test('Prometheus can cancel a pending query and reuse the driver', async (t) => {
  let signal!: () => void
  const started = new Promise<void>((resolve) => {
    signal = resolve
  })
  const server = createServer((req, res) => {
    if (req.url?.includes('query')) {
      signal()
      return
    }
    res.end(JSON.stringify({ status: 'success', data: ['queue_size'] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const d = new PrometheusDriver({ ...profile, port: address.port }, '')
  t.after(async () => {
    await d.close()
    server.closeAllConnections()
    server.close()
  })
  const pending = d.metrics({ id: 'test', query: 'up', seconds: 300 })
  await started
  await d.cancel()
  await assert.rejects(pending, /取消/)
  assert.deepEqual((await d.catalog()).metrics?.names, ['queue_size'])
})
for (const config of prometheus)
  test('Prometheus · live series discovery, instant and range queries', async (t) => {
    const { run, close } = workspace()
    t.after(close)
    const { id, readOnly } = await run('save', config)
    const c = await run('connect', { id })
    assert.ok(readOnly && c.metrics?.names)
    const instant = await run('metricQuery', { id, query: '1 + 2', seconds: 0 })
    assert.equal(instant.series[0].points[0][1], '3')
    const range = await run('metricQuery', { id, query: 'sin(vector(time() / 30))', seconds: 3600 })
    assert.equal(range.type, 'matrix')
    assert.equal(range.series[0].points.length, 241)
  })
