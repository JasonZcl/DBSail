import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { expect } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'

export async function testCatalog({ page, dialog, menu, stage, snap, desktop, row, title }) {
  const click = (name) => dialog().getByRole('button', { name, exact: true }).click()
  const dbAction = async (name) => {
    await page.locator('.menubar').getByText('数据库', { exact: true }).click()
    await menu(name).click()
  }
  async function receive(label) {
    const [file] = await Promise.all([page.waitForEvent('download'), click(label)])
    return readFileSync(await file.path())
  }
  stage('跨表查找 · 指定列与跳转到过滤结果')
  await dbAction('跨表查找数据')
  await dialog().getByLabel('查找内容').fill('林知夏')
  await click('开始查找')
  await expect(dialog().locator('.lookup-progress')).toContainText('查找结束')
  await expect(dialog().locator('.lookup-results')).toContainText('customers')
  await snap('50-value-lookup')
  await dialog().getByLabel('指定字段名').fill('city')
  await dialog().getByLabel('查找内容').fill('上海')
  await click('开始查找')
  await expect(dialog().locator('.lookup-entry').first()).toContainText('上海')
  await dialog().locator('.lookup-result').filter({ hasText: 'customers' }).getByText('打开匹配记录').click()
  await expect(row()).toContainText('上海')
  stage('数据字典 · 只导出结构并核对外键')
  await dbAction('导出数据字典')
  await expect(dialog().locator('.dictionary-preview')).toContainText('customers')
  await snap('51-dictionary')
  if (!desktop) {
    const xlsx = await receive('导出字典')
    const xml = strFromU8(unzipSync(xlsx)['xl/worksheets/sheet1.xml'])
    assert(xml.includes('customers.id'))
    assert(!xml.includes('林知夏'))
    await dialog()
      .getByRole('button', { name: /Markdown/ })
      .click()
    const doc = (await receive('导出字典')).toString()
    assert(doc.includes('## orders') && doc.includes('customers.id'))
    assert(!doc.includes('林知夏'))
  }
  await dialog().getByText('关闭', { exact: true }).click()
  stage('连接管理 · 导入预览、分组、置顶、筛选与脱敏导出')
  await dbAction('管理连接')
  const fixture = {
    format: 'DBSail.connections.v1',
    connections: [
      {
        name: 'Catalog Lab',
        engine: 'postgres',
        host: '127.0.0.1',
        port: 55439,
        database: 'catalog',
        user: 'dbsail',
        schema: 'public',
        tls: true,
        env: 'prod',
        readOnly: false,
        color: '#336791',
      },
      {
        name: 'Index Lab',
        engine: 'elasticsearch',
        host: '127.0.0.1',
        port: 59209,
        database: 'inventory*',
        user: '',
        schema: '',
        tls: true,
        env: 'test',
        readOnly: true,
        color: '#008090',
      },
    ],
  }
  const choose = page.waitForEvent('filechooser')
  await click('导入配置')
  await (
    await choose
  ).setFiles({
    name: 'dbsail.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixture)),
  })
  await click('确认导入')
  const group = dialog().getByLabel('分组 · Catalog Lab', { exact: true })
  await group.fill('财务服务')
  await group.press('Enter')
  await expect(page.locator('.profile-folder')).toContainText('财务服务')
  await title('置顶 · Catalog Lab').click()
  await title('取消置顶 · Catalog Lab').waitFor()
  if (!desktop) {
    await dialog().getByLabel('导出 · Catalog Lab').check()
    const file = JSON.parse((await receive('导出已选 (1)')).toString())
    assert.deepEqual(file.connections, [
      { ...fixture.connections[0], readOnly: true, group: '财务服务', pinned: true },
    ])
  }
  await snap('52-connection-groups')
  await click('完成')
  await title('筛选连接').click()
  await menu('仅置顶').click()
  await expect(page.locator('.connection-node')).toHaveCount(1)
  await expect(page.locator('.connection-node')).toHaveText(/Catalog Lab/)
  await title('清除连接筛选').click()
  await expect(page.locator('.connection-node')).toHaveCount(3)
  await snap('53-filtered-catalog')
  stage('分批导入 · 两万行 CSV、TSV 保留字段映射、长整数 JSONL')
  async function fileTable(name, raw, total, first) {
    await dbAction('从文件导入数据')
    const choose = page.waitForEvent('filechooser')
    await dialog().locator('.file-input').click()
    await (await choose).setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(raw) })
    await expect(dialog().locator('.file-input')).toContainText('分批导入')
    await click('新建目标表')
    await expect(dialog().locator('.import-sample')).toContainText(first)
    await expect(dialog().getByRole('button', { name: '开始导入' })).toBeEnabled()
    if (name.endsWith('.tsv')) {
      await dialog().getByLabel('字段名称 name', { exact: true }).fill('alt_name')
      await dialog()
        .getByRole('switch', { name: /TSV 空字段/ })
        .click()
      await expect(dialog().getByLabel('字段名称 name', { exact: true })).toHaveValue('alt_name')
    }
    await snap('54-import-' + name.split('.')[1])
    await click('开始导入')
    await click('确认写入')
    await expect(page.locator('.dialog')).toHaveCount(0, { timeout: 25000 })
    await expect(row()).toContainText(first)
    await expect(page.locator('.pagination')).toContainText(total)
  }
  await fileTable(
    'stream_orders.csv',
    'id,name\r\n' + Array.from({ length: 20005 }, (_, i) => i + 1 + ',"杭州,' + i + '"').join('\r\n'),
    '20,005',
    '杭州,0',
  )
  await fileTable('stream_labels.tsv', 'id\tname\r\n1\t"别名测试"\r\n2\t', '2', '别名测试')
  await fileTable(
    'stream_json.jsonl',
    '{"name":"读者","number":9007199254740993}\n{"name":"用户","number":12,"more":true}',
    '2',
    '9007199254740993',
  )
}
