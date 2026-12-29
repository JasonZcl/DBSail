import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { expect } from '@playwright/test'

// Generic probes run on any configured test instance. Data-specific checks
// are opt-in and limited to a local, disposable fixture.
export async function testExplore({
  p,
  page,
  snap,
  desktop,
  nativeDialog,
  receiveGenerated,
  typeSql,
  stage,
  dialog,
  row,
  key,
  btn,
}) {
  const label = p.engine
  const seeded = process.env.DBSAIL_EXPLORE_FIXTURES === '1' && p.host === '127.0.0.1'
  const pane = page.locator('.explorer:visible')
  const click = (name) => pane.getByRole('button', { name, exact: true }).click()
  const input = (name) => pane.getByLabel(name, { exact: true })
  if (label === 'questdb') {
    stage('QuestDB · 参数、微秒时间戳与只读查询')
    await typeSql('SELECT cast(:city AS STRING) AS city;')
    await key('ControlOrMeta+Enter')
    await dialog().getByLabel('参数 city').fill('上海')
    await btn('继续执行').click()
    await expect(row()).toContainText('上海')
    if (seeded) {
      await typeSql('SELECT * FROM sail_metrics ORDER BY ts LIMIT 20;')
      await key('ControlOrMeta+Enter')
      await expect(row()).toContainText('9007199254740993')
      await expect(row()).toContainText('2026-01-02 07:08:09.000001')
      await snap('46-questdb')
      await btn('解释').click()
      await page.locator('.plan-node').first().waitFor()
      await snap('47-questdb-plan')
    }
    return
  }
  await pane.waitFor()
  if (label === 'prometheus') {
    stage('Prometheus · 趋势图、即时结果、标签与语言切换')
    const editor = input('PromQL')
    const expression = 'sin(vector(time() / 240))'
    await editor.fill(expression)
    await editor.press('ControlOrMeta+Enter')
    await expect(pane.locator('.metric-plot path')).toHaveCount(1)
    await expect(pane.locator('.metric-results')).toContainText('241')
    const plot = pane.locator('.metric-plot svg')
    await plot.focus()
    await plot.press('ArrowLeft')
    await expect(pane.locator('.metric-tooltip b')).toHaveCount(1)
    await snap('48-prometheus')
    await plot.press('Escape')
    await page.locator('.language-button').click()
    await expect(pane).toContainText('Metrics explorer')
    await expect(editor).toHaveValue(expression)
    await expect(pane.locator('.metric-plot path')).toHaveCount(1)
    const dark = (await page.locator('html').getAttribute('data-theme')) === 'dark'
    if (!dark) await page.getByTitle('Switch theme', { exact: true }).click()
    if (seeded) {
      stage('Prometheus · 大数值小幅波动的纵轴精度')
      await editor.fill('1000000000 + 0.05 * sin(vector(time() / 240))')
      await editor.press('ControlOrMeta+Enter')
      const axis = pane.locator('.metric-y')
      await expect(axis.first()).toContainText('999999999')
      const ticks = (await axis.allTextContents()).map(Number)
      assert.ok(ticks.length >= 3 && ticks[0] < 1e9 && ticks.at(-1) > 1e9)
      assert.equal(new Set(ticks).size, ticks.length)
      await expect.poll(() => axis.evaluateAll((nodes) => nodes.every((n) => n.getBBox().x >= 0))).toBe(true)
      await snap('49-metrics-precision')
    }
    const pair =
      'label_replace(sin(vector(time()/240)), "wave", "sine", "", "")\nor label_replace(cos(vector(time()/240)), "wave", "cosine", "", "")'
    await editor.fill(pair)
    await editor.press('ControlOrMeta+Enter')
    await expect(pane.locator('.metric-plot path')).toHaveCount(2)
    const legend = pane.locator('.metric-legend button').first()
    await legend.click()
    await expect(pane.locator('.metric-plot path')).toHaveCount(1)
    if (seeded) {
      stage('Prometheus · 刷新后仍显示所选曲线')
      const selected = await legend.getAttribute('title')
      const timestamp = pane.locator('.metric-foot small').last()
      const before = await timestamp.innerText()
      await input('Auto refresh').selectOption('15')
      await expect(timestamp).not.toHaveText(before, { timeout: 25000 })
      await input('Auto refresh').selectOption('0')
      await expect(pane.locator('.metric-legend [aria-pressed="true"]')).toHaveAttribute('title', selected)
      await expect(pane.locator('.metric-plot path')).toHaveCount(1)
    }
    await legend.click()
    await expect(pane.locator('.metric-plot path')).toHaveCount(2)
    await expect(pane.locator('.metric-results')).toContainText('482')
    await snap('49-metrics-en')
    if (!dark) await page.getByTitle('Switch theme', { exact: true }).click()
    await click('Table')
    await expect(pane.locator('.grid-row').first()).toContainText('float')
    await page.locator('.language-button').click()
    await click('导出结果')
    await dialog().getByText('JSON', { exact: true }).click()
    if (nativeDialog) await btn('取消').click()
    else {
      const file = await receiveGenerated('导出', 'samples.json', true)
      const rows = JSON.parse(readFileSync(file, 'utf8'))
      assert.equal(rows.length, 482)
      const start = Date.parse(rows[0].time_utc)
      for (const [name, wave] of [
        ['sine', Math.sin],
        ['cosine', Math.cos],
      ]) {
        const points = rows.filter((r) => r.series === '{wave="' + name + '"}')
        assert.equal(points.length, 241)
        for (const [i, point] of points.entries()) {
          const time = start + 15000 * i
          assert.equal(point.time_utc, new Date(time).toISOString())
          assert.equal(point.type, 'float')
          assert.equal(typeof point.value, 'string')
          assert.ok(Math.abs(Number(point.value) - wave(time / 1000 / 240)) < 1e-10)
        }
      }
    }
    await input('查询时间范围').selectOption('0')
    await editor.fill('1 + 2')
    await click('运行')
    await expect(pane.locator('.metric-results')).toContainText('1 个样本')
    await expect(pane.locator('.grid-row').first().locator('.cell').nth(1)).toHaveText('3')
    if (seeded) {
      await input('筛选指标').fill('up')
      await pane.locator('.metric-items [title="up"]').click()
      await click('标签筛选')
      await input('标签名').selectOption('job')
      await input('标签值').selectOption({ label: 'dbsail-lab' })
      await expect(editor).toHaveValue('up{job="dbsail-lab"}')
      await expect(pane.locator('.grid-row').first()).toContainText('dbsail-lab')
      await snap('50-prometheus-labels')
    }
    return
  }
  if (label === 'neo4j') {
    stage('Neo4j · Cypher、路径、属性与只读拦截')
    const cypher = input('Cypher 查询')
    await cypher.fill('RETURN $a AS seq')
    await click('参数')
    await input('Cypher 参数 JSON').fill('{"a":9007199254740993}')
    await cypher.press('ControlOrMeta+Enter')
    await expect(row()).toContainText('9007199254740993')
    await cypher.fill('CREATE (n)')
    await click('运行')
    await expect(pane.locator('.inline-error')).toContainText('只读')
    if (seeded) {
      await input('Cypher 参数 JSON').fill('{}')
      await click('参数')
      await cypher.fill('MATCH p=(n:User)-[:VISITS]->(m:City) RETURN p LIMIT 3')
      await click('运行')
      await expect(pane.locator('.graph-vertex')).toHaveCount(6)
      await expect(pane.locator('.graph-edge-label')).toHaveCount(3)
      await snap('43-neo4j-graph')
      const save = pane.getByTitle('导出关系图 SVG')
      await expect(save).toBeEnabled()
      if (!desktop) {
        const [item] = await Promise.all([page.waitForEvent('download'), save.click()])
        const svg = readFileSync(await item.path(), 'utf8')
        assert.ok(svg.includes('VISITS') && svg.includes('Sail ') && !svg.includes('9007199254740993'))
      }
      await pane.locator('.graph-vertex').first().click()
      await expect(pane.locator('.graph-detail pre')).toContainText('properties')
      await snap('44-neo4j-detail')
      await click('查看相邻节点')
      await expect(pane.locator('.graph-vertex')).toHaveCount(2)
      await click('返回')
      await expect(pane.locator('.graph-vertex')).toHaveCount(6)
      await click('表格')
      await expect(row()).toContainText('properties')
      await snap('45-neo4j-grid')
    }
    return
  }
  stage(label + ' · 索引、检索条件与分批导出')
  await input('过滤索引').waitFor()
  if (!seeded) return
  for (const [name, count] of [
    ['sail_recent', 2],
    ['sail_events', 1],
  ]) {
    await pane.getByTitle(name, { exact: true }).click()
    await expect(pane.locator('.result-tools strong')).toHaveText(count + ' 篇文档')
  }
  await click('sail_orders')
  await expect(pane.locator('.result-tools strong')).toHaveText('207 篇文档')
  await click('字段')
  await input('排序字段').selectOption('order')
  await click('检索')
  await expect(pane.locator('.json-detail pre')).toContainText('9007199254740993')
  await snap('40-mapping-' + label)
  await click('收起映射')
  await click('下一页')
  await expect(pane.locator('.json-detail strong')).toHaveText('order-26')
  await click('上一页')
  await expect(pane.locator('.json-detail strong')).toHaveText('order-1')
  await click('导出全部')
  if (nativeDialog) await btn('取消').click()
  else {
    const file = await receiveGenerated('开始导出', label + '-all.json')
    const text = readFileSync(file, 'utf8')
    assert.equal(JSON.parse(text).length, 207)
    assert.match(text, /9007199254740993/)
  }
  await input('全文关键词').fill('hello')
  await input('全文关键词').press('Enter')
  await expect(pane.locator('.result-tools strong')).toHaveText('104 篇文档')
  await snap('41-hits-' + label)
  await click('DSL')
  const dsl = input('查询 DSL')
  await dsl.fill('{"range":{"amount":{"gt":9007199254741190}}}')
  await dsl.press('ControlOrMeta+Enter')
  await expect(pane.locator('.result-tools strong')).toHaveText('9 篇文档')
  await snap('42-dsl-' + label)
  await dsl.fill('{"script":{}}')
  await click('检索')
  await expect(pane.locator('.inline-error')).toContainText('脚本')
}
