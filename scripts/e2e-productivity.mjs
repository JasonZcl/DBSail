import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

export async function productivity({
  page,
  stage,
  snap,
  row,
  cell,
  typeSql,
  key,
  dialog,
  menu,
  title,
  btn,
  receiveGenerated,
  compact,
}) {
  const editor = page.locator('.cm-content')
  const capture = async (name) => {
    const close = page.locator('.toast button')
    if (await close.isVisible()) await close.click({ timeout: 1000 }).catch(() => {})
    await snap(name)
  }
  const bar = page.locator('.analysis-bar')
  const execute = async (sql) => {
    await typeSql(sql)
    await key('ControlOrMeta+Enter')
  }
  const tools = async (name) => {
    await btn('结果工具').click()
    await menu(name).click()
  }
  const template = async () => {
    await title('更多编辑器操作').click()
    await menu('个人 SQL 模板').click()
    await expect(dialog()).toContainText('新建模板')
  }
  const noOverflow = async (selector) => {
    const bad = await page
      .locator(selector)
      .evaluateAll((nodes) =>
        nodes
          .filter((el) => el.offsetWidth && el.scrollWidth > el.clientWidth + 2)
          .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
      )
    assert.deepEqual(bad, [], JSON.stringify(bad))
  }
  stage('个人模板、补全、联动占位符和编辑器撤销')
  await expect(row()).toContainText('林知夏')
  if (compact) await title('切换主题').click()
  await typeSql('SELECT 10;')
  await template()
  const d = dialog()
  await d.getByLabel('模板名称').fill('字段检索')
  await d.getByLabel('补全缩写').fill('sel')
  await d.getByLabel('适用范围').selectOption('sqlite')
  const sql = 'SELECT ${col} FROM ${tbl} ORDER BY ${col};'
  await d.getByLabel('模板内容').fill(sql)
  await btn('保存模板').click()
  await expect(d.getByRole('alert')).toContainText('内置')
  await d.getByLabel('补全缩写').fill('qord')
  await btn('保存模板').click()
  await expect(d.locator('.templates-list')).toContainText('qord')
  await noOverflow('.templates-layout,.templates-meta,.template-details')
  await capture('71-templates')
  await btn('插入编辑器').click()
  await expect(editor).toContainText('SELECT 10;SELECT col FROM tbl ORDER BY col;')
  await expect(editor).toBeFocused()
  await key('ControlOrMeta+Enter')
  await expect(page.locator('.toast')).toContainText('多个选区')
  await page.keyboard.type('name')
  await expect(editor).toContainText('SELECT name FROM tbl ORDER BY name;')
  await key('Tab')
  await page.keyboard.type('customers')
  await expect(editor).toContainText('SELECT name FROM customers ORDER BY name;')
  await key('Escape')
  await typeSql('qord')
  await key('Control+Space')
  const hint = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'qord' }).first()
  await expect(hint).toBeVisible()
  await hint.click()
  await expect(editor).toContainText('SELECT col FROM tbl ORDER BY col;')
  await key('ControlOrMeta+z')
  await expect(editor).toContainText('qord')
  await key('Escape')
  stage('固定结果、跨查询列序调整、变更前后值和导出')
  await execute(
    "SELECT 1 AS id, 'A' AS team, 10.25 AS amount UNION ALL SELECT 2, 'A', 5.75 UNION ALL SELECT 3,'B',NULL;",
  )
  await expect(cell(2)).toHaveText('10.25')
  await tools('固定当前结果')
  await expect(page.locator('.results-menu b')).toHaveText('1')
  await execute(
    "SELECT 'A' AS team, 20.25 AS amount, 1 AS id\nUNION ALL SELECT 'A', 5.75, 2\nUNION ALL SELECT 'B', NULL, 4;",
  )
  await expect(cell(1)).toHaveText('20.25')
  await tools('与固定结果比对')
  await expect(page.locator('.diff-choices')).toContainText('所有差异 3')
  await expect(row()).toContainText('变更前')
  await expect(page.locator('.cell.diff-after').filter({ hasText: '20.25' })).toHaveCount(1)
  await noOverflow('.result-tabs,.grid-actions,.result-nav')
  await capture('72-diff')
  await page.locator('.diff-choices .changed').click()
  await expect(page.locator('.grid-body .grid-row')).toHaveCount(2)
  await btn('导出').click()
  await expect(dialog()).toContainText('导出')
  const csv = await receiveGenerated('导出', 'changes.csv', true)
  const contents = readFileSync(csv, 'utf8')
  assert.ok(contents.includes('10.25') && contents.includes('20.25') && !contents.includes('5.75'))
  await btn('查看快照').click()
  await expect(cell(2)).toHaveText('10.25')
  await title('重命名固定结果').click()
  await d.locator('input').fill('Before')
  await d.getByText('确定', { exact: true }).click()
  await expect(page.locator('.snapshot-select')).toContainText('Before')
  await expect(title('重新执行此结果的查询')).toHaveCount(0)

  stage('精确分组汇总、下钻明细和英文深色显示')
  await tools('分组统计')
  await page.getByLabel('统计列', { exact: true }).selectOption('1')
  await expect(row()).toContainText('26')
  await expect(row()).toContainText('13')
  await expect(cell(0)).toHaveText('A')
  await cell(0).dblclick()
  await expect(bar).toContainText('分组明细')
  await expect(page.locator('.grid-body .grid-row')).toHaveCount(2)
  await btn('返回分组统计').click()
  await page.locator('.language-button').click()
  await expect(bar).toContainText('Measure')
  await expect(page.locator('.grid-head')).toContainText('Average')
  await expect(page.locator('.grid-head')).not.toContainText('总行数')
  await expect(row()).toContainText('26')
  await noOverflow('.result-tabs,.grid-actions')
  await capture('73-summary-en')
  await page.locator('.language-button').click()
  await tools('已固定的结果')
  await title('移除固定结果').click()
  await d.getByRole('button', { name: '移除', exact: true }).click()
  await expect(page.locator('.results-menu b')).toHaveCount(0)
  await expect(cell(1)).toHaveText('20.25')
  stage('查询历史筛选、按状态删除和取消删除')
  await execute('SELECT * FROM productivity_missing_table;')
  await expect(page.locator('.logs')).toContainText('productivity_missing_table')
  await btn('查询历史').click()
  await expect(page.locator('.log-card').first()).toContainText('productivity_missing_table')
  await page.locator('.history-toolbar button').first().click()
  await page.getByLabel('执行状态', { exact: true }).selectOption('failure')
  await page.getByLabel('执行时间', { exact: true }).selectOption('today')
  await expect(page.locator('.log-card')).toHaveCount(1)
  await noOverflow('.history-toolbar,.history-filters')
  await capture('74-history')
  await title('删除匹配记录').click()
  await d.getByText('取消', { exact: true }).click()
  await expect(page.locator('.log-card')).toHaveCount(1)
  await title('删除匹配记录').click()
  await d.getByRole('button', { name: '删除', exact: true }).click()
  await expect(page.locator('.log-card')).toHaveCount(0)
  await title('重置历史筛选').click()
  await expect(page.locator('.log-card')).toHaveCount(2)
  await page.locator('nav.rail button').first().click()
  await template()
  await expect(d.locator('.templates-list')).toContainText('qord')
  await d.getByRole('button', { name: '删除', exact: true }).click()
  await d.getByRole('button', { name: '删除', exact: true }).click()
  await expect(page.locator('.templates-list button')).toHaveCount(0)
  await key('Escape')
}
