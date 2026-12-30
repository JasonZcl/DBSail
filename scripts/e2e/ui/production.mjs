import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

// Only a file created under e2e.mjs's disposable user-data directory is marked
// as production. Use an independent reader to check what was really committed.
export async function testProduction({
  page,
  stage,
  snap,
  cell,
  btn,
  menu,
  title,
  typeSql,
  key,
  dialog,
  desktop,
  dir,
}) {
  const scope = 'release-check.db'
  const file = desktop
    ? join(dir, scope)
    : join(dir, 'users', readdirSync(join(dir, 'users'))[0], 'databases', scope)
  const d = dialog()
  const button = (name) => d.getByRole('button', { name, exact: true })
  const input = d.getByLabel('确认生产目标')
  const fit = async () => {
    const overflow = await d
      .locator('.production-check,.production-address,.production-input,footer')
      .evaluateAll((list) =>
        list.filter((el) => el.scrollWidth > el.clientWidth + 2).map((el) => el.className),
      )
    assert.deepEqual(overflow, [])
  }
  stage('临时查询 · 不留历史和草稿，复制后仍为临时标签，关闭后无法恢复')
  const workspace = () =>
    page.evaluate(() =>
      Object.entries(localStorage)
        .filter(([k]) => k.endsWith('.workspace'))
        .map(([, v]) => v)
        .join(''),
    )
  const historyFile = join(
    desktop ? join(dir, 'workspace') : join(dir, 'users', readdirSync(join(dir, 'users'))[0]),
    'history.json',
  )
  const closePrivate = async () => {
    await page.locator('.tab.active .tab-close').click()
    await expect(d).toContainText('临时查询关闭后无法恢复')
    await button('放弃并关闭').click()
    await expect(d).toHaveCount(0)
  }
  await page.locator('.menubar').getByText('文件', { exact: true }).click()
  await menu('新建临时查询').click()
  await expect(page.locator('.temporary-notice')).toContainText('不自动保存草稿或查询历史')
  await typeSql("SELECT 'temporary_only' AS content")
  await key('ControlOrMeta+Enter')
  await expect(cell(0)).toHaveText('temporary_only')
  await snap('temporary-query')
  await key('ControlOrMeta+s')
  await expect(d).toContainText('保存到脚本库')
  await button('取消').click()
  await page.locator('.tab.active').click({ button: 'right' })
  await menu('复制为新查询').click()
  await expect(page.locator('.temporary-notice')).toBeVisible()
  await closePrivate()
  await expect(page.locator('.temporary-notice')).toBeVisible()
  await key('ControlOrMeta+t')
  await typeSql("SELECT 'ordinary_draft' AS content")
  await key('ControlOrMeta+Enter')
  await expect(cell(0)).toHaveText('ordinary_draft')
  await expect.poll(workspace).toContain('ordinary_draft')
  assert.doesNotMatch(await workspace(), /temporary_only/)
  assert.match(readFileSync(historyFile, 'utf8'), /ordinary_draft/)
  assert.doesNotMatch(readFileSync(historyFile, 'utf8'), /temporary_only/)
  await typeSql("ALTER USER example IDENTIFIED BY 'test_value'")
  await expect(page.locator('.temporary-notice')).toContainText('检测到疑似凭据')
  await expect.poll(workspace).not.toContain('ordinary_draft')
  assert.doesNotMatch(await workspace(), /test_value|temporary_only/)
  await closePrivate()
  await closePrivate()
  await key('ControlOrMeta+Shift+t')
  await expect(page.locator('.temporary-notice')).toHaveCount(0)
  await expect(page.locator('.tabs .tab')).toHaveCount(2)
  await expect(page.locator('.tab.active')).toContainText('orders')
  stage('生产连接 · 先选生产与切换文件模式都保留只读默认值')
  await title('新建连接').click()
  await d.getByText('SQLite', { exact: true }).click()
  await d
    .locator('select')
    .filter({ has: page.locator('option[value=prod]') })
    .selectOption('prod')
  await d.getByText('新建数据库', { exact: true }).click()
  const readOnly = d.getByRole('switch', { name: /只读连接/ })
  await expect(readOnly).toBeChecked()
  await expect(button('创建并连接')).toBeDisabled()
  await d.getByText('打开已有文件', { exact: true }).click()
  await expect(readOnly).toBeChecked()
  await d.getByText('新建数据库', { exact: true }).click()
  await readOnly.click()
  await d.getByLabel('连接名称', { exact: true }).fill('验收工作区')
  await d.getByPlaceholder(desktop ? '选择新文件位置' : 'project.db').fill(desktop ? file : scope)
  await button('创建并连接').click()
  await expect(page.locator('.source-picker')).toContainText('验收工作区')
  await expect(btn('自动提交')).toBeVisible()
  const reader = new DatabaseSync(file, { readOnly: true })
  const state = () =>
    reader
      .prepare('SELECT label FROM release_check ORDER BY id')
      .all()
      .map((r) => r.label)
  try {
    stage('生产 SQL · 错误输入、取消、重试、检查真实写入范围')
    await typeSql(
      "CREATE TABLE release_check(id INTEGER PRIMARY KEY,label TEXT); INSERT INTO release_check VALUES(1,'原值')",
    )
    const all = () => key('ControlOrMeta+Shift+Enter')
    await all()
    await expect(d.locator('.production-address')).toContainText(scope)
    await expect(button('确认执行')).toBeDisabled()
    await input.fill('release-check')
    await input.press('Enter')
    await expect(button('确认执行')).toBeDisabled()
    await fit()
    await input.fill(scope)
    await expect(button('确认执行')).toBeEnabled()
    await key('Escape')
    await expect(d).toHaveCount(0)
    assert.equal(
      reader.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='release_check'").get().n,
      0,
    )
    await all()
    await expect(input).toHaveValue('')
    await input.fill(scope)
    await snap('production-sql')
    await button('确认执行').click()
    await page.locator('.tree-object[title=release_check] .tree-title').dblclick()
    await expect(cell(1)).toHaveText('原值')
    assert.deepEqual(state(), ['原值'])
    const edit = async (text) => {
      await cell(1).dblclick()
      const field = cell(1).locator('input')
      await field.fill(text)
      await field.press('Enter')
      await btn('提交 1').click()
      await expect(input).toHaveValue('')
      await fit()
    }
    stage('生产表格 · 核对目标、手动事务取消提交、回滚与正常提交')
    await btn('自动提交').click()
    await menu('开启手动事务').click()
    await btn('回滚').waitFor()
    await edit('待回滚')
    await expect(button('写入事务')).toBeDisabled()
    await input.fill(scope)
    await snap('production-grid')
    await button('写入事务').click()
    await expect(d).toHaveCount(0)
    await expect(cell(1)).toHaveText('待回滚')
    assert.deepEqual(state(), ['原值'])
    await btn('提交事务').click()
    await expect(button('提交事务')).toBeDisabled()
    await input.fill(scope)
    await button('取消').click()
    assert.deepEqual(state(), ['原值'])
    await btn('回滚').click()
    await expect(input).toHaveCount(0)
    await button('回滚').click()
    await expect(cell(1)).toHaveText('原值')
    await btn('自动提交').click()
    await menu('开启手动事务').click()
    await btn('回滚').waitFor()
    await edit('已提交')
    await input.fill(scope)
    await button('写入事务').click()
    await expect(d).toHaveCount(0)
    await btn('提交事务').click()
    await expect(input).toHaveValue('')
    await input.fill(scope)
    await button('提交事务').click()
    await expect(btn('自动提交')).toBeVisible()
    assert.deepEqual(state(), ['已提交'])
    stage('生产表格 · 英文深色界面确认，取消后保留编辑')
    await btn('设置').click()
    await d.getByText('深色', { exact: true }).click()
    await key('Escape')
    await page.locator('.language-button').click()
    await cell(1).dblclick()
    await cell(1).locator('input').fill('English')
    await cell(1).locator('input').press('Enter')
    await page.locator('.grid-actions button').filter({ hasText: /1/ }).last().click()
    await d.getByLabel('Confirm production target').fill(scope)
    await fit()
    await snap('production-english')
    await button('Cancel').click()
    await expect(cell(1)).toHaveText('English')
    assert.deepEqual(state(), ['已提交'])
    await page.locator('.language-button').click()
    await title('撤销上一步  Ctrl+Z').click()
    await expect(cell(1)).toHaveText('已提交')

    const action = async (text) => {
      await page.locator('.menubar').getByText('数据库', { exact: true }).click()
      await menu(text).click()
    }
    const confirmTarget = async (text, accept, verify) => {
      await expect(input).toHaveValue('')
      await expect(d.locator('.production-address')).toContainText(scope)
      await expect(button(accept)).toBeDisabled()
      await input.fill('another.db')
      await expect(button(accept)).toBeDisabled()
      await button('取消').click()
      await expect(input).toHaveCount(0)
      verify()
      await d.getByText(text, { exact: true }).click()
      await expect(input).toHaveValue('')
      await input.fill(scope)
      await expect(button(accept)).toBeEnabled()
      await button(accept).click()
    }
    stage('生产建表与文件导入 · 取消不落库，重新确认后从独立连接核对')
    await action('新建表')
    await d.getByLabel('表名').fill('release_import')
    await d.getByLabel('列名 2').fill('name')
    await d.getByText('创建表', { exact: true }).click()
    const tables = () =>
      reader
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'release_%' ORDER BY name")
        .all()
        .map((r) => r.name)
    await confirmTarget('创建表', '执行', () => assert.deepEqual(tables(), ['release_check']))
    await expect(page.locator('.tab.active')).toContainText('release_import')
    await btn('数据').click()
    const names = () =>
      reader
        .prepare('SELECT name FROM release_import ORDER BY id')
        .all()
        .map((r) => r.name)
    await action('从文件导入数据')
    const choose = page.waitForEvent('filechooser')
    await d.locator('.file-input').click()
    await (
      await choose
    ).setFiles({
      name: 'check.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('id,name\r\n1,待更新\r\n90,仅目标保留'),
    })
    await expect(d).toContainText('已映射 2 列')
    await d.getByText('开始导入', { exact: true }).click()
    await confirmTarget('开始导入', '确认写入', () => assert.deepEqual(names(), []))
    await expect(cell(1)).toHaveText('待更新')
    assert.deepEqual(names(), ['待更新', '仅目标保留'])
    const connect = async () => {
      await d.getByLabel('来源连接').selectOption({ label: 'Sail Demo' })
      await d.getByLabel('来源表').selectOption('categories')
      await d.getByLabel('目标连接').selectOption({ label: '验收工作区' })
    }
    stage('生产跨库传输 · 新建目标表和传输前均核对目标')
    await action('跨库数据传输')
    await connect()
    await d.getByText('新建目标表', { exact: true }).click()
    await d.getByLabel('新表名').fill('release_copy')
    await d.getByText('开始传输', { exact: true }).click()
    await confirmTarget('开始传输', '确认写入', () =>
      assert.deepEqual(tables(), ['release_check', 'release_import']),
    )
    await expect(page.locator('.tab.active')).toContainText('release_copy')
    await expect(cell(1)).toHaveText('数码配件')
    const copied = reader
      .prepare('SELECT name FROM release_copy ORDER BY id')
      .all()
      .map((r) => r.name)
    assert.equal(copied.length, 5)
    stage('生产差异写入 · 取消、重新确认、保留目标独有行并复核')
    await action('表数据比对')
    await connect()
    await d.getByLabel('目标表').selectOption('release_import')
    await button('开始比对').click()
    await expect(d).toContainText('字段不同 1')
    await d.getByLabel('选择本页可写差异').check()
    await button('预览写入').click()
    await confirmTarget('预览写入', '确认写入', () => assert.deepEqual(names(), ['待更新', '仅目标保留']))
    await expect.poll(names).toEqual([...copied, '仅目标保留'])
    await expect(d).toContainText('字段不同 0')
    await d.getByText('关闭', { exact: true }).click()
    assert.deepEqual(state(), ['已提交'])
  } finally {
    reader.close()
  }
}
