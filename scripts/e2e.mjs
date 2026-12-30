// Runs the built UI against a fresh, private workspace. No existing DBSail data is used.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { statSync, readFileSync, readdirSync, mkdtempSync } from 'node:fs'
import { productivity } from './e2e/ui/productivity.mjs'
import { appearance } from './e2e/ui/appearance.mjs'
import { testCatalog } from './e2e/ui/catalog.mjs'
import { testExplore } from './e2e/engines/explore.mjs'
import { connectDesktop, fixture, logout, stopChild } from './e2e/lifecycle.mjs'
import { resolve, join } from 'node:path'
import { chromium, _electron, expect } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'

const desktop = process.argv.includes('--desktop')
const mimicMac = !desktop && process.argv.includes('--mac-web')
const mac = mimicMac || process.platform === 'darwin'
const compact = !desktop && process.argv.includes('--compact')
const installed = process.env.DBSAIL_EXE
const out = resolve('work', desktop ? 'e2e-desktop' : 'e2e-web')
const { path: dir, dispose } = fixture(out, 'profile-')
const env = { ...process.env, DBSAIL_HOME: dir, DBSAIL_PORT: '0', DBSAIL_DEV: '0', DBSAIL_UI_TEST: '1' }
const failures = []
let page,
  app,
  server,
  browser,
  step = 'launch',
  address,
  packaged,
  jump
async function snap(name) {
  const path = join(out, name + '.png')
  await page.screenshot({ path, animations: 'disabled', timeout: 9500 })
}
const role = (type, name) => page.getByRole(type, { name, exact: true })
const btn = (name) => role('button', name)
const title = (name) => page.getByTitle(mac ? name.replaceAll('Ctrl+', '⌘+') : name, { exact: true })
const menu = (name) => page.locator('.pop-menu button').filter({ hasText: name }).first()
const active = () => page.locator('.tab.active')
const editor = () => page.locator('.cm-content')
const dialog = () => page.locator('.dialog').last()
const row = (i = 0) => page.locator('.grid-body .grid-row').nth(i)
const cell = (index, i = 0) => row(i).locator('.cell').nth(index)
const has = async (locator, text) => expect(locator).toContainText(text, { timeout: 5000 })
function stage(name) {
  step = name
  console.log('•', name)
}
async function receiveGenerated(label, name, blob = false) {
  const dest = join(dir, name)
  if (packaged && blob) {
    // A packaged Electron run uses CDP and has no ElectronApplication.
    // Keep downloads inside this fixture and avoid the system save dialog.
    const folder = mkdtempSync(join(dir, 'download-'))
    const client = await page.context().newCDPSession(page)
    try {
      await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder })
      await dialog().getByRole('button', { name: label, exact: true }).click()
      const completed = () =>
        readdirSync(folder).filter((file) => !file.endsWith('.crdownload') && !file.endsWith('.tmp'))
      await expect.poll(() => completed().length).toBe(1)
      const saved = join(folder, completed()[0])
      await expect.poll(() => statSync(saved).size).toBeGreaterThan(50)
      return saved
    } finally {
      await client.send('Browser.setDownloadBehavior', { behavior: 'default' }).catch(() => {})
      await client.detach()
    }
  } else if (app && blob) {
    await app.evaluate(({ session }, filePath) => {
      session.defaultSession.once('will-download', (_event, item) => item.setSavePath(filePath))
    }, dest)
    await dialog().getByRole('button', { name: label, exact: true }).click()
    await expect
      .poll(() => {
        try {
          return statSync(dest).size
        } catch {
          return 0
        }
      })
      .toBeGreaterThan(50)
  } else if (app) {
    await app.evaluate(({ dialog }, filePath) => {
      const old = dialog.showSaveDialog
      dialog.showSaveDialog = async () => {
        dialog.showSaveDialog = old
        return { filePath, canceled: false }
      }
    }, dest)
    await dialog().getByRole('button', { name: label, exact: true }).click()
    await expect(page.locator('.dialog')).toHaveCount(0)
  } else {
    const [item] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      dialog().getByRole('button', { name: label, exact: true }).click(),
    ])
    await item.saveAs(dest)
  }
  assert.ok(statSync(dest).size > 50)
  return dest
}
async function chooseBackup(backup, name) {
  if (app) {
    await app.evaluate(({ dialog }, file) => {
      const old = dialog.showOpenDialog
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = old
        return { canceled: false, filePaths: [file] }
      }
    }, backup)
    await dialog().locator('.file-input').click()
    await dialog().getByLabel('恢复到新文件').fill(join(dir, name))
  } else {
    const choose = page.waitForEvent('filechooser')
    await dialog().locator('.file-input').click()
    await (await choose).setFiles(backup)
  }
}
async function testBackup() {
  stage('在线备份、恢复副本并核对订单')
  await page.locator('.tree-scroll').getByText('Sail Demo', { exact: true }).click({ button: 'right' })
  await menu('备份 SQLite').click()
  await has(dialog(), '独立的 .db 文件')
  await snap('13-backup')
  if (installed && desktop) {
    await btn('取消').click()
    return
  }
  const backup = await receiveGenerated(desktop ? '选择保存位置' : '下载备份', 'snapshot.db')
  const sqlite = new DatabaseSync(backup, { readOnly: true })
  const expected = sqlite.prepare('SELECT COUNT(*) AS n FROM orders').get().n
  assert.equal(sqlite.prepare('PRAGMA quick_check').get().quick_check, 'ok')
  sqlite.close()
  await title('新建连接').click()
  await dialog().getByText('SQLite', { exact: true }).click()
  await btn('从备份恢复').click()
  await chooseBackup(backup, 'copy.db')
  await dialog().getByLabel('连接名称', { exact: true }).fill('已还原快照')
  await snap('14-restore')
  await btn('恢复并连接').click()
  await has(page.locator('.source-picker'), '已还原快照')
  await typeSql('SELECT COUNT(*) AS total FROM orders;')
  await key('ControlOrMeta+Enter')
  await has(cell(0), String(expected))
  stage('逐行比对、审核差异写入并复核')
  await typeSql("UPDATE orders SET status='待比对' WHERE id=1;")
  await key('ControlOrMeta+Enter')
  await has(page.locator('.logs'), '执行成功')
  await page.locator('.menubar').getByText('数据库').click()
  await menu('表数据比对').click()
  await dialog().getByLabel('来源连接').selectOption({ label: 'Sail Demo' })
  await dialog().getByLabel('来源表').selectOption('orders')
  await dialog().getByLabel('目标连接').selectOption({ label: '已还原快照' })
  await dialog().getByLabel('目标表').selectOption('orders')
  await btn('开始比对').click()
  await has(dialog(), '字段不同 1')
  await has(dialog().locator('.match-details'), '待比对')
  await dialog().getByLabel('选择本页可写差异').check()
  await snap('19-match')
  await btn('预览写入').click()
  await has(dialog(), 'UPDATE')
  await dialog().getByText('确认写入', { exact: true }).click()
  await has(dialog(), '比对字段的数据一致')
  await dialog().getByText('关闭', { exact: true }).click()
}
async function testPaste() {
  stage('表格粘贴预览、撤销、新增和双向外键导航')
  const original = await cell(4).innerText()
  await cell(4).click()
  // Dispatch the renderer's paste event with a private data transfer. Keep
  // the system clipboard untouched on the machine running these checks.
  await page.locator('.grid-scroll').evaluate((el) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '待复核\t线下门店\r\n已回访\t微信商城\r\n')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await has(dialog(), '将暂存 2 行 · 4 个单元格')
  await has(dialog().locator('.paste-preview'), '微信商城')
  await snap('20-paste')
  await btn('暂存粘贴').click()
  await has(cell(4), '待复核')
  await has(cell(5, 1), '微信商城')
  await btn('提交 2').click()
  await has(dialog(), 'UPDATE')
  await key('Escape')
  await key('ControlOrMeta+z')
  await has(cell(4), original)
  await title('粘贴表格数据  Ctrl+V').click()
  await dialog().getByLabel('写入方式').selectOption('insert')
  await dialog().getByLabel('起始字段').selectOption('1')
  await dialog().getByLabel('粘贴内容').fill('SO-PASTE\t1\t错误值\t测试\t渠道')
  await has(dialog().locator('.inline-error'), '需要填写数字')
  await expect(btn('暂存粘贴')).toBeDisabled()
  await dialog().getByLabel('粘贴内容').fill('SO-PASTE\t1\t78.91\t测试\t渠道')
  await btn('暂存粘贴').click()
  await has(cell(1), 'SO-PASTE')
  await key('ControlOrMeta+z')
  await expect(cell(1)).not.toHaveText('SO-PASTE')
  const pk = await cell(2).innerText()
  await cell(2).click({ button: 'right' })
  await menu('查看关联记录 · customers').click()
  await has(active(), 'customers')
  await has(page.locator('.applied-filters'), pk)
  await expect(cell(0)).toHaveText(pk)
  await cell(0).click({ button: 'right' })
  await menu('查看引用记录 · orders').click()
  await has(active(), 'orders')
  await has(page.locator('.applied-filters'), 'customer_id')
  await expect(cell(2)).toHaveText(pk)
  await active().locator('.tab-close').click()
  await role('tab', 'customers').click()
  await active().locator('.tab-close').click()
  await role('tab', 'orders').click()
  await has(row(), 'SO-')
}
async function testSelection() {
  stage('批量选中、修改、撤销与重做')
  const markRow = (i) => page.getByRole('button', { name: '选择第 ' + i + ' 行', exact: true })
  const selected = () => page.locator('.grid-row[aria-selected=true]')
  await markRow(1).click()
  await markRow(3).click({ modifiers: ['Shift'] })
  await expect(selected()).toHaveCount(3)
  await btn('导出').click()
  await has(dialog(), '仅导出本页选中的 3 行记录')
  await btn('取消').click()
  await btn('批量修改').click()
  await dialog().locator('select').selectOption('4')
  await dialog().getByLabel('统一新值').fill('批量暂存')
  await btn('暂存修改').click()
  await has(cell(4), '批量暂存')
  await has(cell(4, 2), '批量暂存')
  await snap('15-multi-edit')
  await btn('提交 3').click()
  await has(dialog(), 'UPDATE')
  await key('Escape')
  await key('ControlOrMeta+z')
  await expect(cell(4)).not.toHaveText('批量暂存')
  await key(mac ? 'Meta+Shift+z' : 'ControlOrMeta+y')
  await has(cell(4), '批量暂存')
  await title('暂存删除所选行').click()
  await expect(page.locator('.grid-row.delete')).toHaveCount(3)
  await key('ControlOrMeta+z')
  await has(cell(4, 1), '批量暂存')
  await title('撤销全部未提交修改').click()
  await expect(cell(4)).not.toHaveText('批量暂存')
  await cell(0).click()
  await key('ControlOrMeta+a')
  await has(page.locator('.marked-tools'), '已选 100 行')
  await key('Escape')
  await expect(selected()).toHaveCount(0)
}
async function testExport(demoRoot) {
  stage('筛选后的跨库范围和全表选列导出')
  const db = new DatabaseSync(join(demoRoot, 'sail-demo.db'), { readOnly: true })
  const count = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status='已完成'").get().n
  const total = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n
  db.close()
  await page.getByLabel('搜索数据').fill('已完成')
  await page.getByLabel('搜索数据').press('Enter')
  await has(page.locator('.pagination'), '共 ' + count + ' 行')
  await title('跨库传输当前表').click()
  await has(dialog(), count + ' 行 ·')
  await has(dialog(), '仅传输符合当前筛选条件的记录')
  await snap('11-filter-transfer')
  await dialog().locator('label.toggle').filter({ hasText: '仅传输符合当前筛选条件的记录' }).click()
  await has(dialog(), total + ' 行 ·')
  await btn('取消').click()
  await btn('导出').click()
  await dialog().getByText('JSON', { exact: true }).click()
  await dialog().locator('select').selectOption('all')
  await dialog().locator('.export-columns summary').click()
  await dialog().getByText('清空选择', { exact: true }).click()
  await dialog().getByLabel('order_no', { exact: true }).check()
  await dialog().getByLabel('status', { exact: true }).check()
  await snap('12-columns')
  if (installed && desktop) await btn('取消').click()
  else {
    const file = await receiveGenerated('导出', 'filtered.json')
    const data = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(data.length, count)
    assert.ok(
      data.every((r) => r.status === '已完成' && r.order_no.startsWith('SO-') && Object.keys(r).length === 2),
    )
  }
  await title('清空搜索').click()
  await has(page.locator('.pagination'), '共 ' + total + ' 行')
}
async function typeSql(sql) {
  await editor().click()
  await page.keyboard.press(mimicMac ? 'Meta+a' : 'ControlOrMeta+a')
  await page.keyboard.insertText(sql)
  await expect(editor()).toContainText(sql.split('\n')[0])
}
const key = (key) => page.keyboard.press(mimicMac ? key.replace('ControlOrMeta+', 'Meta+') : key)
function watch(p) {
  p.on('pageerror', (e) => {
    failures.push(String(e))
    console.error('UI error', String(e).slice(0, 500))
  })
  p.on('console', (m) => {
    if (m.type() === 'error') {
      failures.push(m.text())
      console.log(m.text().slice(0, 400))
    }
  })
}
async function launch() {
  if (desktop && installed) {
    packaged = spawn(
      resolve(installed),
      [
        // Match Playwright's isolated macOS keychain for local UI tests.
        ...(mac && !env.DBSAIL_E2E_CONFIG ? ['--use-mock-keychain'] : []),
        '--user-data-dir=' + dir,
        '--remote-debugging-port=0',
        '--remote-debugging-address=127.0.0.1',
      ],
      { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    ;({ browser, page } = await connectDesktop(packaged, join(dir, 'DevToolsActivePort')))
    watch(page)
    await page.locator('.grid-row').first().waitFor({ timeout: 90000 })
  } else if (desktop) {
    app = await _electron.launch({
      executablePath: installed || createRequire(import.meta.url)('electron'),
      args: installed ? ['--user-data-dir=' + dir] : ['.', '--user-data-dir=' + dir],
      env,
      timeout: 20000,
    })
    app.on('window', watch)
    page = await app.firstWindow({ timeout: 15000 })
  } else {
    server = spawn(process.execPath, [process.env.DBSAIL_WEB_ENTRY || 'dist/web.cjs'], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    server.stderr.on('data', (d) => console.error(String(d).slice(-400)))
    address = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('web server timeout')), 10000)
      server.stdout.on('data', (data) => {
        const u = String(data).match(/http:\S+/)
        if (u) {
          clearTimeout(timeout)
          resolve(u[0])
        }
      })
      server.once('exit', () => reject(Error('web server stopped')))
    })
    browser = await chromium.launch({ channel: process.env.DBSAIL_CHROME || 'chrome', headless: true })
    page = await browser.newPage({
      viewport: compact ? { width: 1024, height: 690 } : { width: 1440, height: 900 },
      acceptDownloads: true,
    })
    watch(page)
    if (mimicMac)
      await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
    await page.goto(address)
  }
  page.setDefaultTimeout(6500)
}
async function testDuckDB() {
  stage('DuckDB 新建文件、参数查询、执行计划与断开重连')
  await title('新建连接').click()
  const d = dialog()
  await expect(d.locator('.engine-list button')).toHaveCount(20)
  const selectEngine = (name) => d.getByRole('button', { name, exact: true }).click()
  const filter = d.getByLabel('搜索数据库类型')
  await snap('39-connection-picker')
  await filter.fill('pg')
  await selectEngine('PostgreSQL')
  await filter.fill('图数据库')
  await selectEngine('Neo4j')
  await filter.clear()
  const port = d.getByLabel('端口', { exact: true })
  const tls = d.getByRole('switch', { name: /使用 TLS/ })
  await selectEngine('Firebird')
  await expect(port).toHaveValue('3050')
  await expect(tls).toHaveCount(0)
  await expect(d.getByRole('switch', { name: /通过 SSH/ })).toHaveCount(0)
  await expect(d.getByText(/原生加密直连/)).toBeVisible()
  await selectEngine('Redis')
  await expect(port).toHaveValue('6379')
  await expect(d.locator('input[list="databases"]')).toHaveValue('0')
  await expect(d.getByRole('switch', { name: /只读连接/ })).toBeDisabled()
  await expect(d.getByRole('switch', { name: /通过 SSH/ })).toHaveCount(0)
  await snap('31-redis-dialog')
  await selectEngine('MongoDB')
  await expect(port).toHaveValue('27017')
  await expect(d.locator('input[list="databases"]')).toHaveValue('test')
  await expect(d.getByLabel('认证库', { exact: true })).toHaveValue('admin')
  await expect(d.getByRole('switch', { name: /只读连接/ })).toBeDisabled()
  await expect(d.getByRole('switch', { name: /通过 SSH/ })).toHaveCount(0)
  await snap('33-mongo-dialog')
  await selectEngine('SQL Server')
  await expect(port).toHaveValue('1433')
  await expect(tls).toBeChecked()
  await expect(d.locator('input[list="schemas"]')).toHaveValue('dbo')
  await snap('27-sqlserver')
  await selectEngine('Oracle')
  await expect(port).toHaveValue('1521')
  await expect(d.locator('input[list="databases"]')).toHaveValue('FREEPDB1')
  await expect(d.getByRole('switch', { name: /通过 SSH/ })).toHaveCount(0)
  await tls.click()
  await expect(port).toHaveValue('2484')
  await port.fill('1523')
  await tls.click()
  await expect(port).toHaveValue('1523')
  await snap('28-oracle')
  await selectEngine('OceanBase')
  await expect(port).toHaveValue('2881')
  await expect(d.getByPlaceholder('用户名@租户名')).toBeVisible()
  await snap('29-oceanbase')
  await selectEngine('seekdb')
  await expect(port).toHaveValue('2881')
  await expect(d.getByLabel('用户名', { exact: true })).toHaveValue('root')
  await d.getByRole('button', { name: 'ClickHouse' }).click()
  await expect(d.getByLabel('端口', { exact: true })).toHaveValue('8123')
  await expect(d.getByRole('switch', { name: /只读连接/ })).toBeDisabled()
  await d.getByRole('switch', { name: /使用 TLS/ }).click()
  await expect(d.getByLabel('端口', { exact: true })).toHaveValue('8443')
  await snap('24-clickhouse')
  await d.getByRole('button', { name: 'DuckDB' }).click()
  await expect(d.getByText('从备份恢复')).toHaveCount(1)
  await d.getByText('新建数据库', { exact: true }).click()
  await d.getByLabel('连接名称', { exact: true }).fill('分析库')
  await d
    .getByPlaceholder(desktop ? '选择新文件位置' : 'project.duckdb')
    .fill(desktop ? join(dir, 'analytics.duckdb') : 'analytics.duckdb')
  await snap('25-duckdb')
  await btn('创建并连接').click()
  await has(page.locator('.source-picker'), '分析库')
  await typeSql(
    "CREATE TABLE duck_orders AS SELECT 42 AS id, '库帆' AS name;\nCOMMENT ON COLUMN duck_orders.name IS '中文订单标记';",
  )
  await key('ControlOrMeta+Shift+Enter')
  await has(page.locator('.tree-scroll'), 'duck_orders')
  await page.locator('.tree-scroll').getByText('分析库', { exact: true }).click({ button: 'right' })
  await expect(page.locator('.pop-menu button').filter({ hasText: /打开其他数据库/ })).toHaveCount(0)
  await menu('断开连接').click()
  await btn('连接').click()
  await page.locator('.source-schema').waitFor()
  stage('DuckDB 按字段备注定位，结构页按类型筛选')
  await page.locator('.tree-object[title=duck_orders] .tree-title').dblclick()
  await expect(cell(0)).toHaveText('42')
  await cell(0).click()
  await key('ControlOrMeta+g')
  const findColumn = dialog().getByLabel('查找列', { exact: true })
  await findColumn.fill('订单标记')
  await expect(dialog().locator('.column-option mark')).toHaveText('订单标记')
  await findColumn.press('Enter')
  await expect(page.locator('.cell.selected')).toHaveText('库帆')
  await key('F12')
  await page.getByLabel('筛选列名、类型或备注').fill('varchar')
  await expect(page.locator('.meta-table tbody tr')).toHaveCount(1)
  await expect(page.locator('.meta-table .found-column b')).toHaveText('name')
  await active().locator('.tab-close').click()
  await typeSql('SELECT name FROM duck_orders WHERE id = :id;')
  await key('ControlOrMeta+Enter')
  await dialog().getByLabel('参数 id').fill('42')
  await btn('继续执行').click()
  await has(row(), '库帆')
  await typeSql('SELECT * FROM duck_orders ORDER BY name;')
  await btn('解释').click()
  await page.locator('.plan-node').first().waitFor()
  await snap('26-duckdb-plan')
  stage('DuckDB 同文件多架构、同名表、未提交事务保护与切换目标')
  const original = (await active().innerText()).trim()
  const connections = await page.locator('.connection-node').count()
  await typeSql(`CREATE SCHEMA "Sales.Q";
CREATE TABLE "Sales.Q".duck_orders AS SELECT 72 AS id,'异地' AS region;`)
  await key('ControlOrMeta+Shift+Enter')
  await expect(page.locator('.pg-schema .tree-title').filter({ hasText: 'Sales.Q' })).toBeVisible()
  await page.locator('button.source-schema').click()
  await expect(dialog().getByLabel('目标数据库')).toBeDisabled()
  await dialog().getByLabel('目标架构').selectOption('Sales.Q')
  await dialog().getByText('新建查询', { exact: true }).click()
  await expect(page.locator('button.source-schema')).toContainText('Sales.Q')
  await typeSql('SELECT current_schema(),id,region FROM duck_orders')
  await key('ControlOrMeta+Enter')
  await expect(cell(0)).toHaveText('Sales.Q')
  await expect(cell(1)).toHaveText('72')
  await expect(cell(2)).toHaveText('异地')
  await btn('自动提交').click()
  await menu('开启手动事务').click()
  await btn('回滚').waitFor()
  await page.locator('.tree-scroll').getByText('分析库', { exact: true }).click({ button: 'right' })
  await menu('备份 DuckDB').click()
  await expect(dialog().getByText('断开并备份', { exact: true })).toBeDisabled()
  await key('Escape')
  await btn('回滚').click()
  await dialog().getByRole('button', { name: '回滚', exact: true }).click()
  await btn('自动提交').waitFor()
  await snap('duck-schema')
  await page.locator('.tab').filter({ hasText: original }).click()
  await expect(page.locator('button.source-schema')).toContainText('main')
  await typeSql('SELECT id FROM duck_orders')
  await key('ControlOrMeta+Enter')
  await expect(cell(0)).toHaveText('42')
  await expect(page.locator('.connection-node')).toHaveCount(connections)
  if (installed && desktop) return
  stage('DuckDB 断开并备份、恢复新副本和数据验证')
  await page.locator('.tree-scroll').getByText('分析库', { exact: true }).click({ button: 'right' })
  await menu('备份 DuckDB').click()
  await has(dialog(), '断开写连接')
  const backup = await receiveGenerated('断开并备份', 'snapshot.duckdb')
  assert.equal(readFileSync(backup).toString('ascii', 8, 12), 'DUCK')
  await title('新建连接').click()
  await dialog().getByRole('button', { name: 'DuckDB' }).click()
  await btn('从备份恢复').click()
  await chooseBackup(backup, 'analytics_copy.duckdb')
  await dialog().getByLabel('连接名称', { exact: true }).fill('分析库副本')
  await btn('恢复并连接').click()
  await has(page.locator('.source-picker'), '分析库副本')
  await typeSql('SELECT name FROM duck_orders WHERE id = 42;')
  await key('ControlOrMeta+Enter')
  await has(row(), '库帆')
}
async function testMongo(name, p) {
  const pane = page.locator('.mongo-pane:visible')
  const tree = (label) => page.locator('.tree-scroll').getByText(label, { exact: true })
  const clear = async (label) => {
    await tree(label).click({ button: 'right' })
    await menu('断开连接').click()
    await expect(page.locator('.mongo-pane .source-label').filter({ hasText: label })).toHaveCount(0)
  }
  const collection = (label) => pane.locator('.mongo-collection').filter({ hasText: label })
  const form = pane.getByLabel('筛选条件', { exact: true })
  const current = pane.locator('.mongo-rows pre')
  const run = () => pane.getByRole('button', { name: '查询', exact: true }).click()
  await pane.locator('.mongo-list').waitFor()
  await expect(btn('跨库传输')).toBeDisabled()
  if (process.env.DBSAIL_MONGO_FIXTURES === '1' && ['127.0.0.1', 'localhost'].includes(p.host)) {
    await pane.getByLabel('搜索集合').fill('ord')
    await expect(pane.locator('.mongo-collection')).toHaveCount(1)
    await collection('orders').click()
    await pane.getByLabel('搜索集合').fill('')
    await has(current, 'SO-00001')
    await has(current, '9007199254740993')
    await has(current, '1234567890123456.123456789012345678')
    await expect(pane.locator('.mongo-rows article')).toHaveCount(25)
    await snap('34-mongodb')
    // Intercept the renderer write so tests never change the system clipboard.
    await page.evaluate(() => {
      const previous = Object.getOwnPropertyDescriptor(navigator.clipboard, 'writeText')
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: async (text) => {
          window.dbsailCopied = text
          if (previous) Object.defineProperty(navigator.clipboard, 'writeText', previous)
          else delete navigator.clipboard.writeText
        },
      })
    })
    await pane.getByTitle('复制文档', { exact: true }).first().click()
    const copied = await page.evaluate(() => {
      const doc = JSON.parse(window.dbsailCopied)
      delete window.dbsailCopied
      return doc
    })
    assert.equal(copied.externalId.$numberLong, '9007199254740993')
    if (!desktop) {
      await pane.getByRole('button', { name: '导出', exact: true }).click()
      const [item] = await Promise.all([page.waitForEvent('download'), menu('导出当前页').click()])
      const path = join(dir, 'mongo-page.json')
      await item.saveAs(path)
      const documents = JSON.parse(readFileSync(path, 'utf8'))
      assert.equal(documents.length, 25)
      assert.deepEqual(documents[0], copied)
      assert.equal(documents.at(-1).orderNo, 'SO-00025')
    }
    await pane.getByTitle('下一页', { exact: true }).click()
    await has(current, 'SO-00026')
    const exportAll = async (expected, filename) => {
      await pane.getByRole('button', { name: '导出', exact: true }).click()
      await menu('导出全部匹配').click()
      await has(dialog(), expected + ' 篇文档')
      if (desktop && !app) {
        await btn('取消').click()
        return
      }
      const path = await receiveGenerated('开始导出', filename)
      const docs = JSON.parse(readFileSync(path, 'utf8'))
      assert.equal(docs.length, expected)
      return docs
    }
    const whole = await exportAll(83, 'orders-all.json')
    if (whole) {
      assert.deepEqual(whole[0], copied)
      assert.equal(whole.at(-1).orderNo, 'SO-00083')
    }
    await pane.getByTitle('上一页', { exact: true }).click()
    await has(current, 'SO-00001')
    await btn('索引').click()
    await has(pane.locator('.mongo-rows'), 'city_quantity')
    await btn('文档').click()
    await form.fill('{"$where":"blocked"}')
    await run()
    await has(pane.getByRole('alert'), '不支持')
    await form.fill('{\n  "customer.city":"杭州",\n  "quantity":{"$lt":10}\n}')
    await btn('字段与排序').click()
    await pane.getByLabel('字段选择', { exact: true }).fill('{"orderNo":1,"_id":0}')
    await pane.getByLabel('排序', { exact: true }).fill('{"quantity":-1}')
    await form.press('ControlOrMeta+Enter')
    await has(current, 'SO-00007')
    await expect(current).not.toContainText('customer')
    await expect(pane.locator('.mongo-rows article')).toHaveCount(3)
    await snap('35-mongo-filter')
    const subset = await exportAll(3, 'orders-filtered.json')
    if (subset)
      assert.deepEqual(subset, [{ orderNo: 'SO-00007' }, { orderNo: 'SO-00004' }, { orderNo: 'SO-00001' }])
    await collection('已付款订单').click()
    await has(current, 'SO-00001')
    await expect(btn('索引')).toHaveCount(0)
    await collection('empty').click()
    await has(pane, '没有匹配的文档')
    await collection('large').click()
    await has(pane.getByRole('alert'), '4 MiB')
    await btn('字段与排序').click()
    await pane.getByLabel('字段选择', { exact: true }).fill('{"summary":1}')
    await run()
    await has(current, '短')
    await pane.locator('.source-schema').click()
    await expect(dialog().getByLabel('目标数据库').locator('option[value=sailother]')).toHaveCount(1)
    await dialog().getByText('手动输入库名').click()
    await expect(btn('打开数据库')).toBeDisabled()
    await dialog().getByLabel('目标数据库').fill('sailother')
    await btn('打开数据库').click()
    await has(pane.locator('.source-schema'), 'sailother')
    await collection('notes').click()
    await has(current, 'other database')
    await expect(page.locator('.connection-node').filter({ hasText: name })).toHaveCount(1)
    await page.getByRole('tab').filter({ hasText: name }).filter({ hasNotText: 'sailother' }).click()
    await has(current, '短')
    await expect(pane.getByLabel('字段选择', { exact: true })).toHaveValue('{"summary":1}')
  }
  await clear(name)
  await tree(name).click()
  await has(pane.locator('.source-picker'), name)
  await pane.locator('.mongo-list').waitFor()
  await clear(name)
}
async function testRedis(name, p) {
  const pane = page.locator('.redis-pane:visible')
  const item = (label) => page.locator('.tree-scroll').getByText(label, { exact: true })
  const clear = async (label) => {
    await item(label).click({ button: 'right' })
    await menu('断开连接').click()
    await expect(pane.locator('.source-label').filter({ hasText: label })).toHaveCount(0)
  }
  const find = async (pattern, kind = '') => {
    await pane.getByLabel('键名匹配模式').fill(pattern)
    await pane.getByLabel('键类型').selectOption(kind)
    await btn('查找').click()
    await expect(pane.locator('.redis-browser strong')).toHaveText(pattern + (kind ? ' · ' + kind : ''))
  }
  await pane.locator('.redis-browser').waitFor()
  await has(pane.locator('.redis-browser'), '本批')
  await expect(btn('查找')).toBeEnabled()
  const fixture = process.env.DBSAIL_REDIS_FIXTURES === '1' && p.host === '127.0.0.1'
  if (fixture) {
    await find('dbsail:stream', 'stream')
    await pane.locator('.redis-key').filter({ hasText: 'dbsail:stream' }).click()
    await has(pane.locator('.redis-detail'), '进度 110')
    await title('键值下一批').click()
    await has(pane.locator('.redis-detail'), '进度 070')
    await title('键值上一批').click()
    await has(pane.locator('.redis-detail'), '进度 110')
    await find('dbsail:*')
    if (!(await pane.locator('.redis-key').filter({ hasText: 'dbsail:list' }).count()))
      await title('键列表下一批').click()
    await pane.locator('.redis-key').filter({ hasText: 'dbsail:list' }).click()
    await has(pane.locator('.redis-detail'), '列表 001')
    await snap('32-redis')
    await find('dbsail:long')
    await pane.locator('.redis-key').click()
    await title('键值下一批').click()
    await expect(pane.locator('.redis-string')).toHaveText('文末🚢')
    await find('dbsail:plain')
    await pane.locator('.redis-key').click()
    await has(pane.locator('.redis-string'), '000012')
    await pane.locator('.source-schema').click()
    await dialog().getByLabel('数据库编号').fill('1')
    await btn('打开数据库').click()
    await has(pane.locator('.source-schema'), '1')
    await pane.locator('.redis-key').filter({ hasText: 'dbsail:plain' }).click()
    await has(pane.locator('.redis-string'), 'database one')
    await expect(page.locator('.connection-node').filter({ hasText: name })).toHaveCount(1)
  }
  await clear(name)
  await item(name).click()
  await has(pane.locator('.source-picker'), name)
  await expect(pane.locator('.redis-foot').first()).toContainText(/扫描/)
  await clear(name)
}
async function testServerConnections() {
  if (!process.env.DBSAIL_E2E_CONFIG) {
    if (process.argv.includes('--explore')) throw new Error('请指定 DBSAIL_E2E_CONFIG。')
    return
  }
  const configs = JSON.parse(
    readFileSync(process.env.DBSAIL_E2E_CONFIG === '-' ? 0 : process.env.DBSAIL_E2E_CONFIG, 'utf8'),
  )
  const inspector = (p) =>
    ['redis', 'mongodb', 'elasticsearch', 'opensearch', 'neo4j', 'prometheus'].includes(p.engine)
  if (process.argv.includes('--explore')) {
    for (let i = configs.length - 1; i >= 0; i--)
      if (
        !['elasticsearch', 'opensearch', 'neo4j', 'questdb', 'firebird', 'prometheus'].includes(
          configs[i].profile.engine,
        )
      )
        configs.splice(i, 1)
    if (!configs.length) throw new Error('DBSAIL_E2E_CONFIG 中未提供扩展引擎。')
  }
  configs.sort((a, b) => Number(inspector(b.profile)) - Number(inspector(a.profile)))
  const viaJump =
    configs.find(({ profile }) => profile.host === '127.0.0.1' && profile.engine === 'postgres') ??
    configs.find(({ profile }) => profile.host === '127.0.0.1' && profile.engine === 'sqlserver')
  if (desktop && viaJump) {
    const { localJump } = await import('../tests/fixtures/sshLab.ts')
    jump = await localJump([viaJump.profile.port])
    configs.push({ ...viaJump, ssh: jump.profile })
  }
  // A complete run exercises more sessions than the 16-connection limit.
  // Release each verified profile before opening the next engine.
  async function disconnectTest(label) {
    const node = page
      .locator('.tree-scroll .connection-node')
      .filter({ has: page.getByText(label, { exact: true }) })
    await node.getByText(label, { exact: true }).click({ button: 'right' })
    await menu('断开连接').click()
    await expect(node.locator('.dot.online')).toHaveCount(0)
  }
  for (const { profile: p, password, ssh } of configs) {
    const label = {
      postgres: 'PostgreSQL',
      mysql: 'MySQL',
      mariadb: 'MariaDB',
      cockroachdb: 'CockroachDB',
      tidb: 'TiDB',
      clickhouse: 'ClickHouse',
      oracle: 'Oracle',
      oceanbase: 'OceanBase',
      seekdb: 'seekdb',
      redis: 'Redis',
      mongodb: 'MongoDB',
      elasticsearch: 'Elasticsearch',
      opensearch: 'OpenSearch',
      neo4j: 'Neo4j',
      firebird: 'Firebird',
      prometheus: 'Prometheus',
      questdb: 'QuestDB',
      sqlserver: 'SQL Server',
    }[p.engine]
    if (!label) continue
    stage(
      p.engine === 'redis'
        ? 'Redis 键浏览器、重连与凭据检查'
        : p.engine === 'mongodb'
          ? 'MongoDB 文档浏览、筛选、索引与分页导出'
          : ['elasticsearch', 'opensearch', 'neo4j', 'questdb', 'firebird', 'prometheus'].includes(p.engine)
            ? label + ' 表单测试、保存并连接、凭据与断开检查'
            : label + ' 表单测试、保存、参数查询、重连与凭据检查',
    )
    const name = (ssh ? 'SSH ' : 'UI ') + label
    await title('新建连接').click()
    const d = dialog()
    await d.getByText(label, { exact: true }).click()
    await d.getByLabel('连接名称', { exact: true }).fill(name)
    await d.getByLabel('主机', { exact: true }).fill(p.host)
    await d.getByLabel('端口', { exact: true }).fill(String(p.port))
    await d.getByLabel('用户名', { exact: true }).fill(p.user)
    await d
      .locator('.password-wrap input')
      .first()
      .fill(password ?? '')
    await d.locator('input[list="databases"]').fill(p.database)
    if (p.engine === 'mongodb') await d.getByLabel('认证库', { exact: true }).fill(p.authDatabase || 'admin')
    const pg = p.engine === 'postgres' || p.engine === 'cockroachdb'
    const oracle = p.engine === 'oracle',
      mssql = p.engine === 'sqlserver'
    if (pg || mssql || oracle)
      await d
        .locator('input[list="schemas"]')
        .fill(p.schema || (oracle ? p.user.toUpperCase() : mssql ? 'dbo' : 'public'))
    const tls = d.getByRole('switch', { name: /使用 TLS/ })
    if (p.engine === 'firebird') await expect(tls).toHaveCount(0)
    else if ((await tls.isChecked()) !== !!p.tls) await tls.click()
    if ((p.ca || p.serverKey) && !(await d.locator('textarea').count()))
      await d.locator('.advanced-link').click()
    if (p.ca) await d.getByPlaceholder('-----BEGIN CERTIFICATE-----').fill(p.ca)
    if (p.serverKey) await d.getByPlaceholder('-----BEGIN PUBLIC KEY-----').fill(p.serverKey)
    if (ssh) {
      stage('SSH 跳板机连接、指纹校验与重连')
      await d.getByRole('switch', { name: /通过 SSH 隧道连接/ }).click()
      await d.getByLabel('SSH 主机', { exact: true }).fill(ssh.host)
      await d.getByLabel('SSH 端口', { exact: true }).fill(String(ssh.port))
      await d.getByLabel('SSH 用户名', { exact: true }).fill(ssh.user)
      await d.getByLabel('SSH 认证方式', { exact: true }).selectOption('password')
      await d.getByLabel('SSH 密码', { exact: true }).fill(jump.password)
      await d.getByLabel('SSH 主机指纹').fill('SHA256:' + 'a'.repeat(43))
      await btn('测试连接').click()
      await has(d.locator('.inline-error'), 'SSH 主机指纹不匹配')
      assert.equal(jump.authentications, 0)
      await d.getByLabel('SSH 主机指纹').fill(ssh.fingerprint)
      await snap('18-ssh')
    } else if (!desktop) await expect(d.getByRole('switch', { name: /通过 SSH 隧道连接/ })).toHaveCount(0)
    const remember = d.getByRole('switch', { name: /记住密码|记住令牌/ })
    const vault = desktop && (await remember.isEnabled())
    if (vault) await remember.click()
    if (!desktop) await expect(remember).toBeDisabled()
    await btn('测试连接').click()
    await has(d.locator('.inline-ok'), '连接成功')
    await btn('保存并连接').click()
    await has(page.locator('.source-picker'), name)
    const location = page.locator('.source-schema:visible')
    await location.waitFor()
    // The disconnected caption is replaced with a button when the catalog
    // arrives. Measure the visible live element and its toolbar in one frame.
    await expect
      .poll(
        () =>
          location.evaluate((el) => {
            const bar = el.closest('.toolbar')
            return (
              !!bar &&
              el.isConnected &&
              el.getBoundingClientRect().height > 0 &&
              el.getBoundingClientRect().height <= bar.clientHeight
            )
          }),
        { message: '切库按钮需在工具栏内单行显示' },
      )
      .toBe(true)
    const file = desktop
      ? join(dir, 'workspace', 'connections.json')
      : join(dir, 'users', readdirSync(join(dir, 'users'))[0], 'connections.json')
    const raw = readFileSync(file, 'utf8')
    const saved = JSON.parse(raw).find((o) => o.profile.name === name)
    assert.ok(saved)
    if (ssh) {
      assert.equal(raw.includes(jump.password), false)
      assert.equal(saved.profile.ssh.fingerprint, ssh.fingerprint)
    }
    if (password) {
      assert.equal(!!saved.secret, vault)
      if (password.length >= 10) assert.equal(raw.includes(password), false)
    }
    if (['neo4j', 'elasticsearch', 'opensearch', 'questdb', 'prometheus'].includes(p.engine)) {
      await testExplore({
        p,
        page,
        snap,
        desktop,
        nativeDialog: desktop && !app,
        receiveGenerated,
        typeSql,
        stage,
        dialog,
        row,
        key,
        btn,
      })
      await disconnectTest(name)
      continue
    }
    if (p.engine === 'mongodb') {
      await testMongo(name, p)
      continue
    }
    if (p.engine === 'redis') {
      await testRedis(name, p)
      continue
    }
    const fb = p.engine === 'firebird'
    await typeSql(
      fb
        ? 'SELECT :city AS city FROM RDB$DATABASE;'
        : oracle
          ? 'SELECT :city AS city FROM dual;'
          : 'SELECT :city AS city;',
    )
    await key('ControlOrMeta+Enter')
    await dialog().getByLabel('参数 city').fill('DBSail · 上海')
    await btn('继续执行').click()
    await has(row(), 'DBSail · 上海')
    await page.locator('.tree-scroll').getByText(name, { exact: true }).click({ button: 'right' })
    await menu('断开连接').click()
    await btn('连接').click()
    await page.locator('.source-schema').waitFor()
    await typeSql(
      fb
        ? 'SELECT 2026 AS version_ok FROM RDB$DATABASE;'
        : oracle
          ? 'SELECT 2026 AS version_ok FROM dual;'
          : 'SELECT 2026 AS version_ok;',
    )
    await key('ControlOrMeta+Enter')
    await has(row(), '2026')
    await typeSql(
      fb
        ? 'SELECT x.n\nFROM (\n  SELECT 1 AS n FROM RDB$DATABASE\n  UNION ALL\n  SELECT 7 FROM RDB$DATABASE\n) x\nORDER BY x.n DESC\nFETCH FIRST 1 ROW ONLY;'
        : oracle
          ? 'SELECT x.n FROM (SELECT 1 AS n FROM dual UNION ALL SELECT 7 FROM dual) x ORDER BY x.n DESC FETCH FIRST 1 ROW ONLY;'
          : mssql
            ? 'SELECT TOP (1) x.n FROM (SELECT 1 AS n UNION ALL SELECT 7) AS x ORDER BY x.n DESC;'
            : 'SELECT x.n FROM (SELECT 1 AS n UNION ALL SELECT 7) AS x ORDER BY x.n DESC LIMIT 1;',
    )
    await btn('解释').click()
    await page.locator('.plan-node').first().waitFor()
    if (fb) await expect(page.locator('.toast')).toHaveCount(0)
    await snap('17-plan-' + p.engine)
    if ((p.engine === 'seekdb' || p.engine === 'oceanbase') && !p.readOnly) {
      stage(label + ' 向量建表预览与维度检查')
      await page.locator('.menubar').getByText('数据库').click()
      await menu('新建表').click()
      await dialog().getByLabel('表名').fill('doc_vectors')
      await dialog().getByLabel('列名 2').fill('embedding')
      await dialog().getByLabel('列类型 2').selectOption('VECTOR(3)')
      const dimensions = dialog().getByLabel('向量维度 2')
      await dimensions.fill('16001')
      await expect(btn('创建表')).toBeDisabled()
      await dimensions.fill('256')
      await has(dialog().locator('pre'), 'VECTOR(256)')
      await expect(btn('创建表')).toBeEnabled()
      await snap('30-vector-' + p.engine)
      await dialog().getByText('取消', { exact: true }).click()
    }
    if (p.engine === 'mysql' || p.engine === 'mariadb') {
      await typeSql("DO CAST('dbsail' AS UNSIGNED);")
      await key('ControlOrMeta+Enter')
      await has(page.locator('.log-entry.has-warning'), '数据库返回 1 条警告或提示')
      await has(page.locator('.run-stat'), '执行有警告')
    }
    if (
      !ssh &&
      process.env.DBSAIL_GRID_FIXTURES === '1' &&
      p.host === '127.0.0.1' &&
      p.database === 'sail_lab' &&
      ['postgres', 'mysql', 'mariadb'].includes(p.engine)
    ) {
      stage(label + ' 本页筛选、克隆、自增键与高精度回读')
      const { driverGridTools } = await import('./e2e/ui/grid-tools.mjs')
      await driverGridTools({
        page,
        desktop,
        engine: p.engine,
        key,
        btn,
        title,
        menu,
        typeSql,
        dialog,
        cell,
        snap,
      })
    }
    if (desktop && !ssh && ['postgres', 'mysql', 'mariadb'].includes(p.engine)) {
      stage(label + ' 原生备份入口')
      await page.locator('.tree-scroll').getByText(name, { exact: true }).click({ button: 'right' })
      await menu('备份数据库').click()
      const tool = { mysql: 'mysqldump', mariadb: 'mariadb-dump', postgres: 'pg_dump' }[p.engine]
      await has(dialog(), tool + '.exe')
      await has(dialog().locator('.backup-origin'), p.database)
      await snap('21-dump-' + p.engine)
      if (app && process.env.DBSAIL_DUMP_TOOLS) {
        const tools = JSON.parse(readFileSync(process.env.DBSAIL_DUMP_TOOLS, 'utf8'))[p.engine]
        await app.evaluate(({ dialog }, path) => {
          const old = dialog.showOpenDialog
          dialog.showOpenDialog = async () => {
            dialog.showOpenDialog = old
            return { filePaths: [path], canceled: false }
          }
        }, tools.dump)
        const backup = await receiveGenerated(
          '选择 ' + tool,
          p.engine + (p.engine === 'postgres' ? '.dump' : '.sql'),
        )
        assert.ok(statSync(backup).size > 100)
      } else await dialog().getByText('取消', { exact: true }).click()
    }
    if (
      !ssh &&
      ['mysql', 'mariadb', 'tidb', 'seekdb', 'oceanbase'].includes(p.engine) &&
      process.env.DBSAIL_DIRECTORY_FIXTURES === '1' &&
      p.host === '127.0.0.1'
    ) {
      stage(label + ' 未展开库搜索、同名字段定位、跨库 F12、单一连接与原查询目标')
      const beforeCount = await page.locator('.connection-node').count()
      const original = (await active().innerText()).trim()
      await page.locator('.tree-scroll').getByText(name, { exact: true }).click({ button: 'right' })
      await menu('搜索数据库对象').click()
      await d.getByLabel('对象名称').fill('scope_customers')
      await d.getByLabel('精确匹配').check()
      await d.getByRole('button', { name: '搜索', exact: true }).click()
      await expect(d.locator('.object-hit')).toHaveCount(2, { timeout: 12000 })
      await expect(d.locator('.object-errors')).toHaveCount(0)
      await expect(page.locator('button.source-schema')).toContainText('sail_lab')
      await snap('object-search-' + p.engine)
      await d.getByLabel('对象类型').selectOption('column')
      await d.getByLabel('对象名称').fill('remote_name')
      await d.getByLabel('对象名称').press('Enter')
      await expect(d.locator('.object-hit')).toHaveCount(1)
      await d.locator('.object-hit').click()
      await expect(page.locator('.table-pane .source-schema')).toContainText('sail_other')
      await expect(page.locator('.meta-table .found-column b')).toHaveText('remote_name')
      await expect(page.locator('.meta-table')).not.toContainText('local_name')
      await snap('object-location-' + p.engine)
      if (p.engine === 'mysql' || p.engine === 'mariadb') {
        stage(label + ' 视图引用、打开定义与返回原数据库')
        await btn('查找表引用').click()
        const view = d.locator('.view-usage')
        await expect(view).toHaveCount(1)
        await expect(view).toContainText('latest')
        await expect(view).toContainText(p.engine === 'mysql' ? '目录依赖' : '视图 SQL 推断')
        await view.click()
        await expect(page.locator('.table-pane .ddl-code')).toContainText('scope_customers')
        await expect(page.locator('.table-pane .source-schema')).toContainText('sail_other')
      }
      await page.locator('.tab').filter({ hasText: original }).click()
      await typeSql('SELECT * FROM `sail_other`.')
      await key('Control+Space')
      const candidates = page.locator('.cm-tooltip-autocomplete li')
      await expect(candidates.filter({ hasText: 'scope_customers' })).toHaveCount(1)
      await candidates.filter({ hasText: 'scope_customers' }).click()
      await expect(editor()).toHaveText('SELECT * FROM `sail_other`.`scope_customers`')
      await expect(page.locator('.source-schema')).toContainText('sail_lab')
      await typeSql('SELECT c FROM sail_other.scope_customers AS c')
      await key('Home')
      for (let i = 0; i < 8; i++) await key('ArrowRight')
      await page.keyboard.type('.')
      await key('Control+Space')
      await expect(candidates.filter({ hasText: 'remote_name' })).toHaveCount(1)
      await expect(candidates.filter({ hasText: 'local_name' })).toHaveCount(0)
      await key('Escape')
      for (const sql of [
        'SELECT id FROM sail_other.scope_customers',
        'SELECT c.id FROM `sail_other`.`scope_customers` AS c',
      ]) {
        await typeSql(sql)
        await key('End')
        await key('F12')
        await expect(page.locator('.table-pane .source-schema')).toContainText('sail_other')
        await expect(page.locator('.table-pane .meta-table')).toContainText('remote_name')
        await page.locator('.tab').filter({ hasText: original }).click()
        await expect(page.locator('.source-schema')).toContainText('sail_lab')
      }
      await typeSql('SELECT DATABASE(), id FROM scope_customers')
      await key('ControlOrMeta+Enter')
      await expect(cell(0)).toHaveText('sail_lab')
      await expect(cell(1)).toHaveText('71')
      await expect(page.locator('.connection-node')).toHaveCount(beforeCount)
    }
    if (!fb && !ssh && process.env.DBSAIL_SCOPE_TEST === '1' && p.host === '127.0.0.1') {
      stage(label + ' 同实例打开新库并核对当前数据库')
      const next = oracle
        ? process.env.DBSAIL_ORACLE_SCHEMA || 'DSALT'
        : mssql
          ? 'master'
          : pg
            ? 'postgres'
            : p.engine === 'tidb'
              ? 'INFORMATION_SCHEMA'
              : 'information_schema'
      const beforeCount = await page.locator('.connection-node').count()
      await page.locator('button.source-schema').click()
      if (!oracle) await dialog().getByLabel('目标数据库').selectOption(next)
      if (pg || mssql || oracle)
        await dialog()
          .getByLabel('目标架构')
          .selectOption(oracle ? next : mssql ? 'dbo' : 'public')
      await expect(dialog().getByLabel('新连接名称')).toHaveCount(0)
      await snap('23-switch-' + p.engine)
      await dialog().getByText('新建查询', { exact: true }).click()
      await has(page.locator('.source-picker'), name)
      await has(page.locator('.source-schema'), next)
      await expect(page.locator('.connection-node')).toHaveCount(beforeCount)
      await typeSql(
        oracle
          ? "SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM dual;"
          : mssql
            ? 'SELECT DB_NAME();'
            : pg
              ? 'SELECT current_database();'
              : p.engine === 'clickhouse'
                ? 'SELECT currentDatabase();'
                : 'SELECT DATABASE();',
      )
      await key('ControlOrMeta+Enter')
      await expect(cell(0)).toHaveText(next)
    }
    if (ssh) assert.ok(jump.forwards >= 3)
    await disconnectTest(name)
  }
}
async function run() {
  stage('示例库与窗口布局')
  await has(row(), '林知夏')
  await expect(page.locator('.toast.error')).toHaveCount(0)
  await snap('01-workbench')
  await title('切换主题').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await snap('02-dark')
  await title('切换主题').click()
  if (!desktop) {
    await page.setViewportSize({ width: 1024, height: 690 })
    await snap('03-compact')
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  stage('结果筛选、图表和翻页')
  await btn('图表').click()
  await page.getByLabel('分类', { exact: true }).selectOption('4')
  await page.getByLabel('汇总', { exact: true }).selectOption('count')
  await has(page.locator('.bars'), '已完成')
  await page.locator('.result-nav button').first().click()
  await title('下一页').click()
  await has(page.locator('.pagination'), '101')
  await page.getByLabel('搜索数据').fill('林知夏')
  await has(row(), '林知夏')
  await title('清空搜索').click()
  await btn('筛选').click()
  await dialog().getByLabel('筛选字段').selectOption('city')
  await dialog().getByPlaceholder('输入值').fill('上海')
  await dialog().getByText('应用筛选').click()
  await has(cell(2), '上海')
  await btn('清除全部').click()
  stage('执行计划、多结果、危险 SQL 拦截与日志')
  await btn('解释').click()
  await has(page.locator('.plan'), '索引访问')
  await page.locator('.plan-node').last().click()
  await snap('16-explain')
  if (!desktop) {
    await page.setViewportSize({ width: 1024, height: 690 })
    await page.getByLabel('查找计划节点').fill('PRIMARY KEY')
    await expect(page.locator('.plan-node')).toHaveCount(1)
    await snap('16-compact-plan')
    await page.getByLabel('查找计划节点').fill('')
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  await page.locator('.result-nav button').filter({ hasText: '结果集' }).click()
  await has(page.locator('.grid-head'), 'detail')
  await title('新建查询  Ctrl+T').click()
  await typeSql("SELECT 17 AS n;\nSELECT '中文' AS n;")
  await key('ControlOrMeta+Shift+Enter')
  await page.locator('.result-nav button').filter({ hasText: '结果 2' }).click()
  await has(row(), '中文')
  await typeSql('SELECT name, city FROM customers WHERE city = :city LIMIT :n;')
  await key('ControlOrMeta+Enter')
  await dialog().getByLabel('参数 city').fill('上海')
  await dialog().getByLabel('类型 n').selectOption('number')
  await dialog().getByLabel('参数 n').fill('1')
  await dialog().getByText('继续执行').click()
  await has(row(), '上海')
  await expect(page.locator('.grid-row')).toHaveCount(1)
  stage('根据查询结果来源定位原表记录')
  await typeSql('SELECT c.id AS customer_no, c.name AS customer, c.id+1 AS id FROM customers c WHERE c.id=2;')
  await key('ControlOrMeta+Enter')
  await has(page.locator('.grid-head'), 'customer_no')
  await expect(cell(2)).toHaveText('3')
  await cell(2).click({ button: 'right' })
  await expect(menu('按主键查看源记录')).toHaveCount(0)
  await key('Escape')
  const customerName = await cell(1).innerText()
  await cell(1).click({ button: 'right' })
  await menu('按主键查看源记录 · customers').waitFor()
  await snap('22-origin')
  await menu('按主键查看源记录 · customers').click()
  await has(active(), 'customers')
  await has(page.locator('.applied-filters'), 'id')
  await expect(cell(0)).toHaveText('2')
  await expect(cell(1)).toHaveText(customerName)
  await active().locator('.tab-close').click()
  await has(page.locator('.grid-head'), 'customer_no')
  await cell(2).click()
  await key('F12')
  await expect(page.locator('.grid-head')).toContainText('customer_no')
  await cell(1).click()
  await key('F12')
  await expect(page.locator('.found-column b')).toHaveText('name')
  await active().locator('.tab-close').click()
  await has(page.locator('.grid-head'), 'customer_no')
  await typeSql('DELETE FROM orders;')
  await key('ControlOrMeta+Enter')
  await has(dialog(), 'WHERE')
  await dialog().getByText('取消').click()
  await typeSql('SELECT * FROM does_not_exist;')
  await key('ControlOrMeta+Enter')
  await has(page.locator('.logs'), 'does_not_exist')
  await typeSql('select customer_id, sum(amount) from orders group by customer_id;')
  await key('ControlOrMeta+Alt+l')
  await has(editor(), 'SELECT')
  await key('ControlOrMeta+Enter')
  await has(page.locator('.grid-head'), 'customer_id')
  stage('脚本库与全局搜索')
  await key('ControlOrMeta+s')
  await dialog().locator('input').first().fill('DBSail UI Test')
  await dialog().getByText('保存', { exact: true }).click()
  await expect(page.locator('.dialog')).toHaveCount(0)
  await has(active(), 'DBSail UI Test')
  stage('固定标签、关闭并恢复查询草稿')
  await active().click({ button: 'right' })
  await menu('固定标签').click()
  await has(page.locator('.tab').first(), 'DBSail UI Test')
  await title('新建查询  Ctrl+T').click()
  await typeSql('SELECT 3888 AS recovered;')
  await active().locator('.tab-close').click()
  await dialog().getByText('放弃并关闭', { exact: true }).click()
  if (desktop) await key('ControlOrMeta+Shift+t')
  else {
    await page.locator('.menubar').getByText('文件').click()
    await menu('恢复关闭的标签').click()
  }
  await has(editor(), '3888 AS recovered')
  await expect(page.locator('.grid-row')).toHaveCount(0)
  await active().locator('.tab-close').click()
  await dialog().getByText('放弃并关闭', { exact: true }).click()
  await page.locator('.tab.pinned').click()
  await key('ControlOrMeta+k')
  await dialog().getByPlaceholder('搜索表、SQL 脚本或工作台操作…').fill('DBSail UI Test')
  await has(dialog(), '脚本')
  await key('Escape')
  await role('button', '查询历史').click()
  await has(page.locator('.pane-list'), 'does_not_exist')
  await page.locator('nav.rail button').first().click()
  stage('可视化查询与独立 SQL 核对')
  await page.locator('.menubar').getByText('查询', { exact: true }).click()
  await menu('可视化查询').click()
  await dialog().getByLabel('主表', { exact: true }).selectOption('orders')
  const joinSelector = dialog().getByLabel('添加外键关联')
  const options = await joinSelector.locator('option').allTextContents()
  const customers = options.find((text) => text.startsWith('customers ·'))
  assert.ok(customers)
  await joinSelector.selectOption({ label: customers })
  await dialog().getByLabel('选择 customers.city', { exact: true }).check()
  await dialog().getByLabel('选择 orders.amount', { exact: true }).check()
  await dialog().getByLabel('汇总 t1.amount').selectOption('SUM')
  await dialog().getByLabel('排序 t1.amount').selectOption('DESC')
  await btn('添加条件').click()
  await dialog().getByLabel('条件字段 1').selectOption({ label: 't1.status' })
  await dialog().getByLabel('条件值 1').fill('已完成')
  await has(dialog().locator('pre'), 'ORDER BY 2 DESC')
  await snap('10-builder')
  await btn('在编辑器打开').click()
  await key('ControlOrMeta+Enter')
  await has(page.locator('.grid-head'), 'sum_amount')
  const demoRoot = desktop ? join(dir, 'workspace') : join(dir, 'users', readdirSync(join(dir, 'users'))[0])
  const db = new DatabaseSync(join(demoRoot, 'sail-demo.db'), { readOnly: true })
  const expected = db
    .prepare(
      "SELECT c.city, SUM(o.amount) AS total FROM orders o JOIN customers c ON o.customer_id=c.id WHERE o.status='已完成' GROUP BY c.city ORDER BY total DESC",
    )
    .get()
  db.close()
  await has(cell(0), expected.city)
  assert.ok(Math.abs(Number((await cell(1).innerText()).replaceAll(',', '')) - expected.total) < 0.01)
  stage('表格双击编辑，手动事务写入与回滚')
  await role('tab', 'orders').click()
  await has(row(), 'SO-')
  await expect(page.locator('.toast.error')).toHaveCount(0)
  await testExport(demoRoot)
  await testSelection()
  await testPaste()
  const before = await cell(4).innerText()
  await btn('自动提交').click()
  await menu('开启手动事务').click()
  await btn('回滚').waitFor()
  await cell(4).dblclick()
  await cell(4).locator('input').fill('测试状态')
  await cell(4).locator('input').press('Enter')
  await btn('提交 1').click()
  await has(dialog(), 'UPDATE')
  await snap('04-review')
  await dialog().getByText('写入事务', { exact: true }).click()
  await expect(page.locator('.grid-actions')).not.toContainText('提交 1')
  await has(cell(4), '测试状态')
  await btn('回滚').click()
  await dialog().getByText('回滚', { exact: true }).click()
  await has(cell(4), before)
  await btn('结构').click()
  await has(page.locator('.meta-scroll'), 'customer_id')
  await btn('索引').click()
  await has(page.locator('.meta-scroll'), 'idx_orders_date')
  await btn('外键').click()
  await has(page.locator('.meta-scroll'), 'customers')
  await btn('DDL').click()
  await has(page.locator('.ddl-code'), 'CREATE TABLE')
  stage('ER 图与聚焦')
  await btn('关系图').click()
  await page.locator('.entity').first().waitFor()
  await page.getByLabel('聚焦关系表').selectOption('')
  await expect(page.locator('.entity')).toHaveCount(8)
  await page.waitForTimeout(500)
  await snap('05-diagram')
  const saveSvg = title('导出关系图 SVG')
  await expect(saveSvg).toBeEnabled()
  if (!desktop) {
    const [saved] = await Promise.all([page.waitForEvent('download'), saveSvg.click()])
    const svg = readFileSync(await saved.path(), 'utf8')
    assert.ok(saved.suggestedFilename().endsWith('.svg'))
    assert.match(svg, /orders.customer_id = customers.id/)
    assert.ok(svg.includes('PK') && svg.includes('FK') && !svg.includes('林知夏'))
  }
  const line = page.locator(
    '.react-flow__edge[aria-label="orders.customer_id = customers.id"] .react-flow__edge-path',
  )
  await line.waitFor({ state: 'attached' })
  const point = await line.evaluate((path) => {
    const spot = path
      .getPointAtLength(Math.min(14, path.getTotalLength() / 3))
      .matrixTransform(path.getScreenCTM())
    return { x: spot.x, y: spot.y }
  })
  await page.mouse.click(point.x, point.y)
  await expect(page.getByLabel('选择外键').locator('option:checked')).toHaveText(
    'orders.customer_id = customers.id',
  )
  await btn('生成 JOIN').click()
  await has(editor(), 'JOIN "main"."customers"')
  await key('ControlOrMeta+Enter')
  await has(row(), 'SO-')
  stage('可视化建表和 CSV 预览导入')
  await page.locator('.menubar').getByText('数据库').click()
  await menu('新建表').click()
  await dialog().getByLabel('表名').fill('sail_import')
  await dialog().getByLabel('列名 2').fill('name')
  await has(dialog().locator('pre'), 'CREATE TABLE')
  await snap('06-designer')
  await dialog().getByText('创建表', { exact: true }).click()
  await has(active(), 'sail_import')
  await btn('数据').click()
  await btn('导入').click()
  const choose = page.waitForEvent('filechooser')
  await dialog().locator('.file-input').click()
  const file = await choose
  await file.setFiles({
    name: 'data.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('id,name\r\n1,小海\r\n2,"Hello, world"\r\n3,=2+2'),
  })
  await has(dialog(), '小海')
  await has(dialog(), '已映射 2 列')
  await snap('07-import')
  await dialog().getByText('开始导入').click()
  await dialog().getByText('确认写入').click()
  await has(row(), '小海')
  await has(row(1), 'Hello, world')
  stage('新增、修改和暂存删除')
  await btn('新增行').click()
  await dialog().getByLabel('name', { exact: true }).fill('test write')
  await dialog().getByText('暂存', { exact: true }).click()
  await btn('提交 1').click()
  await dialog().getByText('确认提交').click()
  await has(row(3), 'test write')
  await cell(1, 3).click()
  await btn('暂存删除所选行').click()
  await btn('提交 1').click()
  await dialog().getByText('确认提交').click()
  await expect(page.locator('.grid-row')).toHaveCount(3)
  if (!desktop) {
    stage('下载并校验 CSV、TSV、JSON、JSONL、SQL 和 Excel')
    for (const [fmt, ext] of [
      ['CSV', 'csv'],
      ['TSV', 'tsv'],
      ['JSON', 'json'],
      ['JSONL', 'jsonl'],
      ['SQL', 'sql'],
      ['Excel', 'xlsx'],
    ]) {
      await btn('导出').click()
      await dialog().getByText(fmt, { exact: true }).click()
      const [item] = await Promise.all([
        page.waitForEvent('download', { timeout: 20000 }),
        dialog().getByRole('button', { name: '导出', exact: true }).click(),
      ])
      const path = join(out, 'export.' + ext)
      await item.saveAs(path)
      assert.ok(statSync(path).size > 0)
      const file = readFileSync(path)
      if (ext === 'json') assert.equal(JSON.parse(file)[0].name, '小海')
      if (ext === 'jsonl') assert.equal(JSON.parse(file.toString().split('\n')[0]).name, '小海')
      if (ext === 'tsv') assert.ok(file.toString().includes('id\tname'))
      if (ext === 'sql') assert.ok(file.toString().includes('INSERT INTO "main"."sail_import"'))
      if (ext === 'csv') assert.ok(file.toString().includes("'=2+2"))
      if (ext === 'xlsx') assert.ok(strFromU8(unzipSync(file)['xl/worksheets/sheet1.xml']).includes('小海'))
    }
    stage('导入导出的 Excel 文件到新表')
    await btn('导入').click()
    const picker = page.waitForEvent('filechooser')
    await dialog().locator('.file-input').click()
    await (await picker).setFiles(join(out, 'export.xlsx'))
    await has(dialog(), 'Excel 工作表')
    await dialog().getByText('新建目标表', { exact: true }).click()
    await dialog().getByLabel('新表名').fill('xlsx_copy')
    await has(dialog(), '已映射 2 列')
    await dialog().getByText('开始导入').click()
    await dialog().getByText('确认写入').click()
    await has(active(), 'xlsx_copy')
    await has(row(), '小海')
    await has(row(2), '=2+2')
    stage('新建独立 SQLite 连接和跨库追加')
    await title('新建连接').click()
    await dialog().getByText('SQLite', { exact: true }).click()
    await dialog().getByPlaceholder('project.db').fill('new.db')
    await dialog().getByText('创建并连接').click()
    await has(page.locator('.source-picker'), 'new.db')
    await typeSql('CREATE TABLE copied(id INTEGER PRIMARY KEY,name TEXT);')
    await key('ControlOrMeta+Enter')
    await has(page.locator('.tree-scroll'), 'copied')
    await role('button', '跨库传输').click()
    await dialog().getByLabel('来源连接').selectOption({ label: 'Sail Demo' })
    await dialog().getByLabel('来源表').selectOption('sail_import')
    await dialog().getByLabel('目标连接').selectOption({ label: 'new.db' })
    await dialog().getByLabel('目标表').selectOption('copied')
    await has(dialog(), '已映射 2 列')
    await dialog().getByText('开始传输').click()
    await dialog().getByText('确认写入').click()
    await has(row(), '小海')
    await has(row(1), 'Hello, world')
    await has(page.locator('.pagination'), '共 3 行')
    stage('用来源结构新建目标表，预览并执行迁移')
    await role('button', '跨库传输').click()
    await dialog().getByLabel('来源连接').selectOption({ label: 'Sail Demo' })
    await dialog().getByLabel('来源表').selectOption('customers')
    await dialog().getByLabel('目标连接').selectOption({ label: 'new.db' })
    await dialog().getByText('新建目标表', { exact: true }).click()
    await dialog().getByLabel('新表名').fill('customer_copy')
    await dialog().getByLabel('字段名称 city', { exact: true }).fill('location')
    await dialog().getByText('预览建表 SQL').click()
    await has(dialog(), 'CREATE TABLE "main"."customer_copy"')
    await snap('08-transfer')
    await dialog().getByText('开始传输').click()
    await dialog().getByText('确认写入').click()
    await has(page.locator('.pagination'), '共 24 行')
    await has(row(), '林知夏')
    await has(page.locator('.tree-scroll'), 'customer_copy')
    stage('结构比对、勾选补齐与 SQL 草稿')
    await page.locator('.menubar').getByText('数据库').click()
    await menu('数据库结构比对').click()
    await dialog().getByLabel('来源连接').waitFor()
    const databases = await dialog().getByLabel('来源连接').locator('option').allTextContents()
    assert.ok(databases.some((s) => s.includes('Sail Demo')))
    if ((await dialog().getByLabel('来源连接').inputValue()) !== 'sail-demo')
      await dialog().getByTitle('交换来源和目标', { exact: true }).click()
    await dialog().getByLabel('选择 customers customers', { exact: true }).check()
    await dialog().getByText('预览补齐 SQL').click()
    await has(dialog(), 'CREATE TABLE "main"."customers"')
    await snap('09-compare')
    await dialog().getByText('在目标库打开 SQL').click()
    await has(editor(), 'CREATE TABLE')
    await has(page.locator('.source-picker'), 'new.db')
    await key('ControlOrMeta+Enter')
    await has(page.locator('.logs'), '执行成功')
    await has(page.locator('.tree-scroll'), 'customers')
  }
  await testBackup()
  stage('主题切换和设置的持久化')
  await role('button', '设置').click()
  await dialog().getByText('深色', { exact: true }).click()
  await dialog().getByText('完成').click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await has(page.locator('.tabs'), 'DBSail UI Test')
  await has(page.locator('.tab.pinned'), 'DBSail UI Test')
  await testDuckDB()
  await testServerConnections()
  assert.deepEqual(failures, [])
}
try {
  await launch()
  if (process.argv.includes('--appearance')) {
    await appearance({ page, app, desktop, stage, snap, row, cell, typeSql, key, dialog, mac })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--recovery')) {
    await has(row(), '林知夏')
    const { testRecovery } = await import('./e2e/ui/recovery.mjs')
    await testRecovery({ page, desktop, dir, stage, typeSql, key, cell, snap })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--production')) {
    await has(row(), '林知夏')
    const { testProduction } = await import('./e2e/ui/production.mjs')
    await testProduction({ page, stage, snap, cell, btn, menu, title, typeSql, key, dialog, desktop, dir })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--grid-benchmark')) {
    await has(row(), '林知夏')
    const { gridBenchmark } = await import('./e2e/ui/grid.mjs')
    await gridBenchmark({ page, key, stage })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--review') || process.argv.includes('--grid-tools')) {
    await has(row(), '林知夏')
    const testGrid = process.argv.includes('--grid-tools')
      ? (await import('./e2e/ui/grid-tools.mjs')).testGridTools
      : (await import('./e2e/ui/review.mjs')).testChanges
    const demoRoot = desktop ? join(dir, 'workspace') : join(dir, 'users', readdirSync(join(dir, 'users'))[0])
    const writer = new DatabaseSync(join(demoRoot, 'sail-demo.db'))
    try {
      await testGrid({
        page,
        stage,
        snap,
        row,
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
      })
    } finally {
      writer.close()
    }
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--selection')) {
    const { gridSelection } = await import('./e2e/ui/selection.mjs')
    await gridSelection({
      page,
      stage,
      snap,
      row,
      title,
      btn,
      typeSql,
      key,
      dialog,
      menu,
      compact,
      receiveGenerated,
    })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--wide-grid')) {
    const { wideGrid } = await import('./e2e/ui/grid.mjs')
    await wideGrid({ page, stage, snap, row, title, btn, typeSql, key, dialog, menu, compact })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--productivity')) {
    await productivity({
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
    })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--enterprise-fixture')) {
    assert.equal(desktop, false)
    await has(row(), '林知夏')
    const { enterpriseCatalog } = await import('./e2e/engines/enterprise.mjs')
    await enterpriseCatalog({ page, stage, snap, key, dialog, typeSql })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--pg-directory')) {
    await has(row(), '林知夏')
    const { postgresDirectory } = await import('./e2e/engines/postgres.mjs')
    await postgresDirectory({
      page,
      dialog,
      title,
      btn,
      menu,
      stage,
      snap,
      typeSql,
      key,
      cell,
      receiveGenerated,
    })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--tools')) {
    await has(row(), '林知夏')
    if (compact) await title('切换主题').click()
    await testCatalog({ page, dialog, menu, stage, snap, desktop, row, title })
    assert.deepEqual(failures, [])
  } else if (process.argv.includes('--engines') || process.argv.includes('--explore')) {
    await has(row(), '林知夏')
    if (compact) await title('切换主题').click()
    if (!process.argv.includes('--explore')) await testDuckDB()
    await testServerConnections()
    assert.deepEqual(failures, [])
  } else await run()
  if (!desktop) await logout(page)
} catch (e) {
  console.error('FAILED', step, e.message?.replace(/http[s]?:\/\/\S+/g, '<local>').slice(0, 950))
  if (page) {
    console.log(
      (
        await page
          .locator('body')
          .innerText({ timeout: 2000 })
          .catch(() => '')
      ).slice(-620),
    )
    await snap('failure').catch(() => {})
  }
  process.exitCode = 1
} finally {
  if (packaged || app) {
    if (mac) await page?.evaluate(() => window.dbsail.action('close')).catch(() => {})
    else
      await page
        ?.getByTitle('退出', { exact: true })
        .click({ timeout: 1200 })
        .catch(() => {})
    await stopChild(packaged || app.process(), 4000)
  }
  if (browser) await browser.close().catch(() => {})
  if (app) await app.close().catch(() => {})
  await stopChild(server)
  jump?.close()
  await dispose()
}
if (!process.exitCode) console.log('PASS', desktop ? 'desktop' : 'web')
