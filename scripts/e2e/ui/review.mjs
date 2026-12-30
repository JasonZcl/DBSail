import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { expect } from '@playwright/test'

// The caller owns both connections to a private test workspace. No configured
// server, system clipboard or existing user database participates in this test.
export async function testChanges({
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
  compact,
  receiveGenerated,
  writer,
}) {
  const d = dialog()
  const submit = () => d.getByRole('button', { name: '确认提交', exact: true })

  const edit = async (i, j, text) => {
    const box = cell(j, i)
    await box.dblclick()
    const input = box.locator('input')
    await input.fill(text)
    await input.press('Enter')
    await expect(input).toHaveCount(0)
  }
  const data = () => writer.prepare('SELECT * FROM review_lab ORDER BY id').all()
  const fit = async () => {
    const overflow = await d
      .locator(
        '.review-toolbar,.review-context,.review-tools,.review-scroll,.review-body,.review-notice,.review-decisions,footer',
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((n) => n.scrollWidth > n.clientWidth + 2)
          .map((n) => [n.className, n.scrollWidth, n.clientWidth]),
      )
    assert.deepEqual(overflow, [])
    const rect = await d.boundingBox()
    const height = await page.evaluate(() => innerHeight)
    assert(rect.y >= 0 && rect.y + rect.height <= height)
  }
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: async (s) => {
        window.reviewCopy = s
      },
    })
  })
  stage('变更预览 · 特殊列、整行与字段撤销、筛选和复制的范围')
  await typeSql(`CREATE TABLE review_lab(id INTEGER PRIMARY KEY, status TEXT, note TEXT, "__proto__" TEXT, region TEXT DEFAULT '西湖');
 INSERT INTO review_lab(id,status,note,"__proto__") VALUES(1,'已发货','快递','原值'),(2,'已付款',NULL,'旧值'),(3,'草稿','保留','v3'),(4,'待核对','外部删除','v4');`)
  await key('ControlOrMeta+Shift+Enter')
  await page.locator('.tree-object[title=review_lab] .tree-title').dblclick()
  await expect(cell(1)).toHaveText('已发货')
  await edit(0, 3, '保留字段')
  await edit(0, 1, '误改')
  await cell(1).click({ button: 'right' })
  await menu('撤销该字段的暂存').click()
  await expect(cell(1)).toHaveText('已发货')
  await expect(cell(3)).toHaveText('保留字段')
  await edit(0, 2, '将撤销')
  await edit(1, 1, '备货中')
  await edit(1, 2, '优先配送')
  await edit(1, 3, '本地字段')
  await cell(1, 2).click()
  await title('暂存删除所选行').click()
  await btn('提交 3').click()
  await fit()
  await expect(d.locator('.review-item')).toHaveCount(3)
  await expect(d.locator('.review-sql')).toContainText('"__proto__"')
  await title('撤销字段 note').click()
  await expect(d.locator('.review-sql')).not.toContainText('将撤销')
  await d.getByLabel('搜索暂存记录').fill('草稿')
  await expect(d.locator('.review-item')).toHaveCount(1)
  await expect(submit()).toHaveCount(0)
  await expect(btn('复制全部 SQL')).toBeDisabled()
  await expect(btn('批量核对 3')).toBeDisabled()
  await btn('撤销该行更改').click()
  await expect(d.locator('.review-item')).toHaveCount(2)
  await btn('复制全部 SQL').click()
  await expect.poll(() => page.evaluate(() => window.reviewCopy)).toContain('优先配送')
  const script = await page.evaluate(() => window.reviewCopy)
  assert.equal(script.match(/UPDATE /g)?.length, 2)
  assert.doesNotMatch(script, /将撤销|DELETE|误改/)
  await d.locator('.review-item').first().click()
  await key('ArrowDown')
  await expect(d.locator('.review-item.active')).toContainText('id = 2')
  await expect(d.locator('.review-marker')).toContainText('NULL')
  await snap('review-pending')
  await btn('批量核对 2').click()
  await expect(d.locator('.review-checked')).toContainText('已核对 2')
  await expect(submit()).toBeEnabled()
  stage('变更预览 · 第 2 项冲突，全批回滚，按原主键读取，逐列选择后只暂存')
  writer.exec(`UPDATE review_lab SET status='已退款',note='请勿发货',region='滨江' WHERE id=2`)
  await submit().click()
  await expect(d.locator('.inline-error')).toContainText('第 2 项')
  await expect(submit()).toBeDisabled()
  await expect(d.locator('.review-item.active')).toContainText('id = 2')
  assert.equal(data()[0]['__proto__'], '原值')
  await btn('核对库中值').click()
  await expect(d.locator('.review-decisions')).toHaveCount(2)
  await expect(d.locator('.other').last()).toContainText('滨江')
  await expect(btn('合并到暂存')).toBeDisabled()
  await fit()
  await snap('review-conflicts')
  await d.locator('.review-decisions').first().getByText('采用库中值').click()
  await expect(btn('合并到暂存')).toBeDisabled()
  await d.locator('.review-decisions').last().getByText('保留暂存值').click()
  await expect(btn('合并到暂存')).toBeEnabled()
  await btn('合并到暂存').click()
  await expect(d.locator('.review-sql')).toContainText('已退款')
  await expect(d.locator('.review-sql')).not.toContainText('备货中')
  await expect(d.locator('.review-sql')).toContainText('优先配送')
  assert.equal(data()[1].note, '请勿发货')
  assert.equal(data()[0]['__proto__'], '原值')
  stage('变更预览 · 合并后再次变动仍拦截，保留未改字段，确认写入并重读')
  writer.exec("UPDATE review_lab SET region='余杭' WHERE id=2")
  await submit().click()
  await expect(d.locator('.inline-error')).toContainText('第 2 项')
  await btn('核对库中值').click()
  await expect(btn('合并到暂存')).toBeEnabled()
  await expect(d.locator('.review-decisions')).toHaveCount(0)
  await btn('合并到暂存').click()
  await expect(d.locator('.review-sql')).toContainText('余杭')
  await submit().click()
  await expect(d).toHaveCount(0)
  await expect(cell(3)).toHaveText('保留字段')
  const rows = data()
  assert.equal(rows[0].note, '快递')
  assert.equal(rows[0]['__proto__'], '保留字段')
  assert.deepEqual(
    [rows[1].status, rows[1].note, rows[1].region, rows[1]['__proto__']],
    ['已退款', '优先配送', '余杭', '本地字段'],
  )
  assert.equal(rows.length, 4)
  stage('变更预览 · 变更中的删除、已消失记录、英文深色窄窗口')
  await cell(1, 2).click()
  await title('暂存删除所选行').click()
  await edit(3, 2, '已暂存的说明')
  await btn('提交 2').click()
  writer.exec("UPDATE review_lab SET status='其他人修改' WHERE id=3; DELETE FROM review_lab WHERE id=4;")
  await btn('批量核对 2').click()
  await expect(btn('待处理 2')).toBeVisible()
  await expect(submit()).toBeDisabled()
  await btn('待处理 2').click()
  await expect(d.locator('.inline-error')).toContainText('未找到记录')
  await btn('待处理 2').click()
  await btn('保留库中记录').click()
  await expect(d.locator('.review-item')).toHaveCount(1)
  await btn('核对库中值').click()
  await expect(d.locator('.inline-error')).toContainText('未找到记录')
  await expect(submit()).toBeDisabled()
  await btn('撤销该行更改').click()
  await expect(d).toHaveCount(0)
  await expect(cell(1, 2)).toHaveText('其他人修改')
  await title('刷新数据').click()
  await expect(page.locator('.grid-row')).toHaveCount(3)
  await edit(0, 1, '正在复核')
  await edit(1, 1, '本地状态')
  writer.exec("UPDATE review_lab SET status='远端状态' WHERE id=1")
  await page.locator('.language-button').click()
  await page.locator('html[lang=en]').waitFor()
  if ((await page.locator('html').getAttribute('data-theme')) !== 'dark') await title('Switch theme').click()
  if (compact) await page.setViewportSize({ width: 880, height: 530 })
  await btn('Apply 2').click()
  await btn('Check 2 rows').click()
  await expect(d.locator('.review-decisions')).toHaveCount(1)
  await fit()
  await snap('review-en-dark')
  await btn('Use database').click()
  await btn('Merge locally').click()
  await expect(d.locator('.review-item')).toHaveCount(1)
  await key('Escape')
  await expect(cell(1)).toHaveText('远端状态')
  assert.equal(data()[1].status, '已退款')
  await page.locator('.language-button').click()
  await page.locator('html[lang="zh-CN"]').waitFor()
  await title('撤销上一步  Ctrl+Z').click()
  await expect(cell(1)).toHaveText('远端状态')
  await expect(cell(1, 1)).toHaveText('已退款')
  await expect(page.locator('.grid-actions')).not.toContainText('提交 1')
  stage('变更预览 · 结构变动后取消刷新、保存原始字段和暂存值，再放弃并重读')
  await edit(1, 3, '改表前的暂存')
  await title('导出暂存记录').click()
  await expect(d).toContainText('敏感信息')
  await btn('取消').click()
  const status = page.locator('.statusbar')
  await expect(status).toContainText('review_lab · 5 列')
  writer.exec('ALTER TABLE review_lab ADD COLUMN extension TEXT')
  await title('刷新结构与数据').click()
  await expect(d).toContainText('放弃未提交的更改')
  await btn('取消').click()
  await expect(page.locator('.table-pane')).toContainText('表结构已变更')
  await expect(page.locator('.grid-row')).toHaveCount(0)
  await expect(status).toContainText('review_lab · 6 列')
  await snap('review-schema')
  await btn('导出暂存副本').click()
  const saved = await receiveGenerated('导出 JSON', 'pending.json', true)
  const result = JSON.parse(readFileSync(saved, 'utf8'))
  assert.equal(result.table, 'review_lab')
  assert.deepEqual(
    result.fields.map((c) => c.name),
    ['id', 'status', 'note', '__proto__', 'region'],
  )
  assert.deepEqual(result.changes, [
    {
      action: 'update',
      original: [2, '已退款', '优先配送', '本地字段', '余杭'],
      values: [{ column: '__proto__', value: '改表前的暂存' }],
    },
  ])
  await btn('重新加载').click()
  await btn('放弃并继续').click()
  await expect(cell(3, 1)).toHaveText('本地字段')
  await expect(title('导出暂存记录')).toHaveCount(0)
  await expect(status).toContainText('review_lab · 6 列')
  assert.equal(data()[1]['__proto__'], '本地字段')
}
