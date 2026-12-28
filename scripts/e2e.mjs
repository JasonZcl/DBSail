// Runs the built UI against a fresh, private workspace. No existing DBSail data is used.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { statSync, readFileSync, readdirSync } from 'node:fs'
import { fixture, logout, stopChild } from './e2e-lifecycle.mjs'
import { resolve, join } from 'node:path'
import { chromium, _electron, expect } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'

const desktop = process.argv.includes('--desktop')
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
const title = (name) => page.getByTitle(name, { exact: true })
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
async function receiveGenerated(label, name) {
  const dest = join(dir, name)
  if (app) {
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
  await key('Control+Enter')
  await has(cell(0), String(expected))
  stage('逐行比对、审核差异写入并复核')
  await typeSql("UPDATE orders SET status='待比对' WHERE id=1;")
  await key('Control+Enter')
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
  await key('Control+z')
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
  await key('Control+z')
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
  await key('Control+z')
  await expect(cell(4)).not.toHaveText('批量暂存')
  await key('Control+y')
  await has(cell(4), '批量暂存')
  await title('暂存删除所选行').click()
  await expect(page.locator('.grid-row.delete')).toHaveCount(3)
  await key('Control+z')
  await has(cell(4, 1), '批量暂存')
  await title('撤销全部未提交修改').click()
  await expect(cell(4)).not.toHaveText('批量暂存')
  await cell(0).click()
  await key('Control+a')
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
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(sql)
  await expect(editor()).toContainText(sql.split('\n')[0])
}
const key = (key) => page.keyboard.press(key)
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
      ['--user-data-dir=' + dir, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
      { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const portFile = join(dir, 'DevToolsActivePort')
    let port
    for (let i = 0; i < 180 && !port; i++) {
      try {
        port = Number(readFileSync(portFile, 'utf8').split('\n')[0])
      } catch {
        /* browser is writing */
      }
      if (!port) await new Promise((r) => setTimeout(r, 100))
    }
    if (!port) throw Error('Test application did not start')
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
    const context = browser.contexts()[0]
    page = context.pages()[0] || (await context.waitForEvent('page', { timeout: 8000 }))
    watch(page)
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
    page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
    watch(page)
    await page.goto(address)
  }
  page.setDefaultTimeout(6500)
}
async function testDuckDB() {
  stage('DuckDB 新建文件、参数查询、执行计划与断开重连')
  await title('新建连接').click()
  const d = dialog()
  await expect(d.locator('.engine-list button')).toHaveCount(8)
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
  await typeSql("CREATE TABLE duck_orders AS SELECT 42 AS id, '库帆' AS name;")
  await key('Control+Enter')
  await has(page.locator('.tree-scroll'), 'duck_orders')
  await page.locator('.tree-scroll').getByText('分析库', { exact: true }).click({ button: 'right' })
  await expect(page.locator('.pop-menu button').filter({ hasText: /打开其他数据库/ })).toHaveCount(0)
  await menu('断开连接').click()
  await btn('连接').click()
  await page.locator('.source-schema').waitFor()
  await typeSql('SELECT name FROM duck_orders WHERE id = :id;')
  await key('Control+Enter')
  await dialog().getByLabel('参数 id').fill('42')
  await btn('继续执行').click()
  await has(row(), '库帆')
  await typeSql('SELECT * FROM duck_orders ORDER BY name;')
  await btn('解释').click()
  await page.locator('.plan-node').first().waitFor()
  await snap('26-duckdb-plan')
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
  await key('Control+Enter')
  await has(row(), '库帆')
}
async function testServerConnections() {
  if (!process.env.DBSAIL_E2E_CONFIG) return
  const configs = JSON.parse(readFileSync(process.env.DBSAIL_E2E_CONFIG, 'utf8'))
  const viaJump = configs.find(({ profile }) => profile.host === '127.0.0.1' && profile.engine === 'postgres')
  if (desktop && viaJump) {
    const { localJump } = await import('../tests/sshLab.ts')
    jump = await localJump([viaJump.profile.port])
    configs.push({ ...viaJump, ssh: jump.profile })
  }
  for (const { profile: p, password, ssh } of configs) {
    const label = {
      postgres: 'PostgreSQL',
      mysql: 'MySQL',
      mariadb: 'MariaDB',
      cockroachdb: 'CockroachDB',
      tidb: 'TiDB',
      clickhouse: 'ClickHouse',
    }[p.engine]
    if (!label) continue
    stage(label + ' 表单测试、保存、参数查询、重连与凭据检查')
    const name = (ssh ? 'SSH ' : 'UI ') + label
    await title('新建连接').click()
    const d = dialog()
    await d.getByText(label, { exact: true }).click()
    await d.getByLabel('连接名称', { exact: true }).fill(name)
    await d.getByLabel('主机', { exact: true }).fill(p.host)
    await d.getByLabel('端口', { exact: true }).fill(String(p.port))
    await d.getByLabel('用户名', { exact: true }).fill(p.user)
    await d.getByPlaceholder('输入密码', { exact: true }).fill(password ?? '')
    await d.locator('input[list="databases"]').fill(p.database)
    const pg = p.engine === 'postgres' || p.engine === 'cockroachdb'
    if (pg) await d.locator('input[list="schemas"]').fill(p.schema || 'public')
    if (p.tls) await d.getByRole('switch', { name: /使用 TLS/ }).click()
    else if (p.serverKey) await d.locator('.advanced-link').click()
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
    const remember = d.getByRole('switch', { name: /记住密码/ })
    const vault = desktop && (await remember.isEnabled())
    if (vault) await remember.click()
    if (!desktop) await expect(remember).toBeDisabled()
    await btn('测试连接').click()
    await has(d.locator('.inline-ok'), '连接成功')
    await btn('保存并连接').click()
    await has(page.locator('.source-picker'), name)
    await page.locator('.source-schema').waitFor()
    await typeSql('SELECT :city AS city;')
    await key('Control+Enter')
    await dialog().getByLabel('参数 city').fill('DBSail · 上海')
    await btn('继续执行').click()
    await has(row(), 'DBSail · 上海')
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
    await page.locator('.tree-scroll').getByText(name, { exact: true }).click({ button: 'right' })
    await menu('断开连接').click()
    await btn('连接').click()
    await page.locator('.source-schema').waitFor()
    await typeSql('SELECT 2026 AS version_ok;')
    await key('Control+Enter')
    await has(row(), '2026')
    await typeSql('SELECT x.n FROM (SELECT 1 AS n UNION ALL SELECT 7) AS x ORDER BY x.n DESC LIMIT 1;')
    await btn('解释').click()
    await page.locator('.plan-node').first().waitFor()
    await snap('17-plan-' + p.engine)
    if (p.engine === 'mysql' || p.engine === 'mariadb') {
      await typeSql("DO CAST('dbsail' AS UNSIGNED);")
      await key('Control+Enter')
      await has(page.locator('.log-entry.has-warning'), '数据库返回 1 条警告或提示')
      await has(page.locator('.run-stat'), '执行有警告')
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
    if (!ssh && process.env.DBSAIL_SCOPE_TEST === '1' && p.host === '127.0.0.1') {
      stage(label + ' 同实例打开新库并核对当前数据库')
      const next = pg ? 'postgres' : p.engine === 'tidb' ? 'INFORMATION_SCHEMA' : 'information_schema'
      const caption = '独立连接 ' + label
      await page.locator('button.source-schema').click()
      await has(dialog(), '打开其他数据库')
      await expect(btn('添加并连接')).toBeDisabled()
      await dialog().getByLabel('目标数据库').selectOption(next)
      if (pg) await dialog().getByLabel('目标架构').selectOption('public')
      await dialog().getByLabel('新连接名称').fill(caption)
      if (pg) await snap('23-switch')
      await btn('添加并连接').click()
      await has(page.locator('.source-picker'), caption)
      await has(page.locator('.source-schema'), next)
      await typeSql(
        pg
          ? 'SELECT current_database();'
          : p.engine === 'clickhouse'
            ? 'SELECT currentDatabase();'
            : 'SELECT DATABASE();',
      )
      await key('Control+Enter')
      await expect(cell(0)).toHaveText(next)
    }
    if (ssh) assert.ok(jump.forwards >= 3)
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
  await key('Control+Shift+Enter')
  await page.locator('.result-nav button').filter({ hasText: '结果 2' }).click()
  await has(row(), '中文')
  await typeSql('SELECT name, city FROM customers WHERE city = :city LIMIT :n;')
  await key('Control+Enter')
  await dialog().getByLabel('参数 city').fill('上海')
  await dialog().getByLabel('类型 n').selectOption('number')
  await dialog().getByLabel('参数 n').fill('1')
  await dialog().getByText('继续执行').click()
  await has(row(), '上海')
  await expect(page.locator('.grid-row')).toHaveCount(1)
  stage('根据查询结果来源定位原表记录')
  await typeSql('SELECT c.id AS customer_no, c.name AS customer, c.id+1 AS id FROM customers c WHERE c.id=2;')
  await key('Control+Enter')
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
  await typeSql('DELETE FROM orders;')
  await key('Control+Enter')
  await has(dialog(), 'WHERE')
  await dialog().getByText('取消').click()
  await typeSql('SELECT * FROM does_not_exist;')
  await key('Control+Enter')
  await has(page.locator('.logs'), 'does_not_exist')
  await typeSql('select customer_id, sum(amount) from orders group by customer_id;')
  await key('Control+Alt+l')
  await has(editor(), 'SELECT')
  await key('Control+Enter')
  await has(page.locator('.grid-head'), 'customer_id')
  stage('脚本库与全局搜索')
  await key('Control+s')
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
  if (desktop) await key('Control+Shift+t')
  else {
    await page.locator('.menubar').getByText('文件').click()
    await menu('恢复关闭的标签').click()
  }
  await has(editor(), '3888 AS recovered')
  await expect(page.locator('.grid-row')).toHaveCount(0)
  await active().locator('.tab-close').click()
  await dialog().getByText('放弃并关闭', { exact: true }).click()
  await page.locator('.tab.pinned').click()
  await key('Control+k')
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
  await key('Control+Enter')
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
  await has(editor(), 'JOIN "customers"')
  await key('Control+Enter')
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
    stage('下载并校验 CSV、JSON、SQL 和 Excel')
    for (const [fmt, ext] of [
      ['CSV', 'csv'],
      ['JSON', 'json'],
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
      if (ext === 'sql') assert.ok(file.toString().includes('INSERT INTO "sail_import"'))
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
    await key('Control+Enter')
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
    await has(dialog(), 'CREATE TABLE "customer_copy"')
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
    await has(dialog(), 'CREATE TABLE "customers"')
    await snap('09-compare')
    await dialog().getByText('在目标库打开 SQL').click()
    await has(editor(), 'CREATE TABLE')
    await has(page.locator('.source-picker'), 'new.db')
    await key('Control+Enter')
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
  if (process.argv.includes('--engines')) {
    await has(row(), '林知夏')
    await testDuckDB()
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
