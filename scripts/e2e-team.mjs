// Two independent browser contexts exercise the built standalone CLI over HTTPS.
// The temporary trust override is confined to these Playwright contexts.
import { chromium, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { get } from 'node:https'
import { existsSync, readFileSync } from 'node:fs'
import { fixture, logout, requestLogout, stopChild } from './e2e-lifecycle.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const { path: root, dispose } = fixture(tmpdir(), 'dbsail-team-test-')
const file = (name) => join(root, name)
const host = '127.0.0.1'
const temp = createServer()
await new Promise((resolve, reject) => {
  temp.once('error', reject)
  temp.listen(0, host, resolve)
})
const port = temp.address().port
await new Promise((resolve) => temp.close(resolve))
const origin = 'https://' + host + ':' + port
let proc, browser
const gitSsl = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
const openssl = process.env.DBSAIL_OPENSSL || (existsSync(gitSsl) ? gitSsl : 'openssl')
const helper = process.env.DBSAIL_USER_TOOL || 'scripts/team-users.mjs'
const errors = []
try {
  execFileSync(
    openssl,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      file('key.pem'),
      '-out',
      file('cert.pem'),
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { windowsHide: true, stdio: 'pipe' },
  )
  const create = () =>
    execFileSync(process.execPath, [helper, file('accounts.json'), 'alice', 'bob'], {
      windowsHide: true,
      stdio: 'pipe',
    })
  create()
  const people = JSON.parse(readFileSync(file('accounts.json'), 'utf8'))
  assert.throws(create)
  assert.equal(JSON.parse(readFileSync(file('accounts.json'), 'utf8')).alice, people.alice)
  proc = spawn(process.execPath, [process.env.DBSAIL_WEB_ENTRY || 'dist/web.cjs'], {
    env: {
      ...process.env,
      DBSAIL_HOME: file('store'),
      DBSAIL_USERS: file('accounts.json'),
      DBSAIL_HOST: host,
      DBSAIL_PORT: String(port),
      DBSAIL_ORIGIN: origin,
      DBSAIL_CERT: file('cert.pem'),
      DBSAIL_KEY: file('key.pem'),
      DBSAIL_ALLOWED_HOSTS: '',
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('HTTPS startup timeout')), 12000)
    proc.stdout.on('data', (buf) => {
      const output = String(buf)
      if (output.includes(origin)) {
        clearTimeout(timer)
        assert.ok(!Object.values(people).some((token) => output.includes(token)))
        resolve()
      }
    })
    proc.once('exit', () => {
      clearTimeout(timer)
      reject(Error('HTTPS startup failed'))
    })
  })
  const status = await new Promise((resolve, reject) => {
    get(origin, { ca: readFileSync(file('cert.pem')) }, (res) => {
      res.resume()
      resolve(res.statusCode)
    }).once('error', reject)
  })
  assert.equal(status, 200)
  browser = await chromium.launch({ channel: process.env.DBSAIL_CHROME || 'chrome', headless: true })
  const visit = async (name, english = false) => {
    const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1330, height: 830 } })
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => errors.push(e.name))
    await page.goto(origin)
    if (english) {
      await page.locator('.gate-appearance .language-button').click()
      await page.getByLabel('Appearance', { exact: true }).selectOption('dark')
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    }
    await page.getByPlaceholder(english ? 'Personal access key' : '个人访问密钥').fill(people[name])
    await page.getByText(english ? 'Open workspace' : '进入工作区', { exact: true }).click()
    await expect(page.locator('.web-badge')).toHaveText(name)
    await expect(page.locator('.grid-row').first()).toContainText('林知夏')
    return page
  }
  const alice = await visit('alice')
  const write = async (page, name, shared, sql) => {
    await page
      .getByTitle(process.platform === 'darwin' ? '新建查询  ⌘+T' : '新建查询  Ctrl+T', { exact: true })
      .click()
    await page.locator('.cm-content').click()
    await page.keyboard.insertText(sql)
    await page.keyboard.press('ControlOrMeta+s')
    await page.getByLabel('脚本名称').fill(name)
    if (shared) await page.getByRole('switch', { name: /共享到此工作区/ }).click()
    await page.locator('.dialog').getByText('保存', { exact: true }).click()
    await expect(page.locator('.dialog')).toHaveCount(0)
  }
  await write(alice, '私人查询', false, 'SELECT 17 AS private_test;')
  await write(alice, '订单总数', true, 'SELECT COUNT(*) AS total FROM orders;')
  async function templates(page) {
    await page.getByTitle('更多编辑器操作', { exact: true }).click()
    await page.getByRole('menuitem', { name: '个人 SQL 模板' }).click()
    await expect(page.locator('.templates-list')).toBeVisible()
  }
  await templates(alice)
  await alice.getByLabel('模板名称').fill('私人工作表')
  await alice.getByLabel('补全缩写').fill('privatetpl')
  await alice.getByLabel('模板内容').fill('SELECT ${field} FROM ${name};')
  await alice.getByRole('button', { name: '保存模板' }).click()
  await expect(alice.locator('.templates-list')).toContainText('privatetpl')
  await alice.keyboard.press('Escape')
  const bob = await visit('bob', true)
  await expect(bob.locator('html')).toHaveAttribute('lang', 'en')
  await expect(bob.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(alice.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await bob.locator('.language-button').click()
  await expect(bob.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await templates(bob)
  await bob.getByTitle('刷新模板列表', { exact: true }).click()
  await expect(bob.getByTitle('刷新模板列表', { exact: true })).toBeEnabled()
  await expect(bob.locator('.templates-list button')).toHaveCount(0)
  await bob.keyboard.press('Escape')
  await bob.getByRole('button', { name: '脚本库', exact: true }).click()
  const entries = bob.locator('.pane-list .script-item')
  await expect(entries).toHaveCount(1)
  await expect(entries).toContainText('订单总数')
  await expect(entries).toContainText('alice')
  await entries.click()
  const sharedEditor = bob.locator('.cm-content')
  await expect(sharedEditor).toBeFocused()
  await expect(sharedEditor).toContainText('AS total')
  await bob.keyboard.press('End')
  await entries.click()
  await expect(sharedEditor).toBeFocused()
  await expect(bob.getByRole('tab', { name: /订单总数/ })).toHaveCount(1)
  await bob.keyboard.press('ControlOrMeta+Enter')
  await expect(bob.locator('.grid-row').first()).toContainText('520')
  await bob.keyboard.press('ControlOrMeta+s')
  await bob.getByLabel('脚本名称').fill('个人副本')
  await bob.locator('.dialog').getByText('保存', { exact: true }).click()
  await expect(bob.locator('.dialog')).toHaveCount(0)
  await expect(entries).toHaveCount(2)
  await alice.getByRole('button', { name: '查询历史', exact: true }).click()
  await expect(alice.locator('.pane-list')).not.toContainText('AS total')
  await alice.getByRole('button', { name: '脚本库', exact: true }).click()
  await expect(alice.locator('.pane-list .script-item')).toHaveCount(2)
  await expect(alice.locator('.pane-list')).not.toContainText('个人副本')
  await logout(bob)
  // Closing the confirmation must leave the same session and transaction alive.
  const sql = async (text) => {
    await alice.locator('.cm-content').click()
    await alice.keyboard.press('ControlOrMeta+a')
    await alice.keyboard.insertText(text)
  }
  await alice
    .getByTitle(process.platform === 'darwin' ? '新建查询  ⌘+T' : '新建查询  Ctrl+T', { exact: true })
    .click()
  await alice.getByRole('button', { name: '自动提交', exact: true }).click()
  await alice.getByText('开启手动事务', { exact: true }).click()
  await expect(alice.getByRole('button', { name: '回滚', exact: true })).toBeVisible()
  await sql("UPDATE orders SET status='等待退出' WHERE id=1;")
  await alice.keyboard.press('ControlOrMeta+Enter')
  await expect(alice.locator('.logs')).toContainText('执行成功')
  const query = 'SELECT status FROM orders WHERE id=1;'
  await sql(query)
  await requestLogout(alice)
  const confirm = alice.getByRole('dialog')
  await expect(confirm).toContainText('SQL 草稿')
  await expect(confirm).toContainText('事务将回滚')
  await confirm.getByText('取消', { exact: true }).click()
  await expect(alice.locator('.cm-content')).toContainText(query)
  await alice.keyboard.press('ControlOrMeta+Enter')
  await expect(alice.locator('.grid-row').first()).toContainText('等待退出')
  await requestLogout(alice)
  await confirm.getByText('确认退出', { exact: true }).click()
  await expect(alice.getByPlaceholder('个人访问密钥')).toBeVisible()
  await alice.getByPlaceholder('个人访问密钥').fill(people.alice)
  await alice.getByText('进入工作区', { exact: true }).click()
  await expect(alice.locator('.grid-row').first()).toContainText('林知夏')
  await alice
    .getByTitle(process.platform === 'darwin' ? '新建查询  ⌘+T' : '新建查询  Ctrl+T', { exact: true })
    .click()
  await sql("SELECT COUNT(*) AS pending FROM orders WHERE status='等待退出';")
  await alice.keyboard.press('ControlOrMeta+Enter')
  await expect(alice.locator('.grid-row').first().locator('.cell').first()).toHaveText('0')
  // A second browser with the same login must not join the other page's
  // transaction implicitly, even when it already had a connection.
  const other = await visit('alice')
  await alice.getByRole('button', { name: '自动提交', exact: true }).click()
  await alice.getByText('开启手动事务', { exact: true }).click()
  await expect(alice.getByRole('button', { name: '回滚', exact: true })).toBeVisible()
  await sql("UPDATE orders SET status='接管测试' WHERE id=1;")
  await alice.keyboard.press('ControlOrMeta+Enter')
  await expect(alice.locator('.logs')).toContainText('执行成功')
  const otherQuery = async () => {
    await other.locator('.cm-content').click()
    await other.keyboard.press('ControlOrMeta+a')
    await other.keyboard.insertText(query)
    await other.keyboard.press('ControlOrMeta+Enter')
  }
  await otherQuery()
  await expect(other.locator('.logs')).toContainText('其他页面')
  const source = other.locator('.tree-scroll').getByText('Sail Demo', { exact: true })
  const take = other.getByRole('dialog')
  await source.click()
  await expect(take).toContainText('接管手动事务')
  await take.getByText('取消', { exact: true }).click()
  await sql(query)
  await alice.keyboard.press('ControlOrMeta+Enter')
  await expect(alice.locator('.grid-row').first()).toContainText('接管测试')
  await source.click()
  await take.getByText('接管事务', { exact: true }).click()
  await expect(other.getByRole('button', { name: '回滚', exact: true })).toBeVisible()
  await otherQuery()
  await expect(other.locator('.grid-row').first()).toContainText('接管测试')
  await alice.keyboard.press('ControlOrMeta+Enter')
  await expect(alice.locator('.logs')).toContainText('其他页面')
  await requestLogout(alice)
  await confirm.getByText('确认退出', { exact: true }).click()
  await expect(alice.getByPlaceholder('个人访问密钥')).toBeVisible()
  await other.getByRole('button', { name: '回滚', exact: true }).click()
  await take.getByText('回滚', { exact: true }).click()
  await expect(other.getByRole('button', { name: '自动提交', exact: true })).toBeVisible()
  await otherQuery()
  await expect(other.locator('.grid-row').first()).not.toContainText('接管测试')
  await other.getByRole('button', { name: '自动提交', exact: true }).click()
  await other.getByText('开启手动事务', { exact: true }).click()
  await expect(other.getByRole('button', { name: '回滚', exact: true })).toBeVisible()
  await other.locator('.cm-content').click()
  await other.keyboard.press('ControlOrMeta+a')
  await other.keyboard.insertText('SELECT no_such_column_for_dbsail;')
  await other.keyboard.press('ControlOrMeta+Enter')
  await expect(other.locator('.tx-actions')).toContainText('需回滚')
  await expect(other.getByRole('button', { name: '提交事务', exact: true })).toBeDisabled()
  await other.getByRole('button', { name: '回滚', exact: true }).click()
  await take.getByText('回滚', { exact: true }).click()
  await expect(other.getByRole('button', { name: '自动提交', exact: true })).toBeVisible()
  await otherQuery()
  await expect(other.locator('.grid-row').first()).toBeVisible()
  await requestLogout(other)
  await take.getByText('确认退出', { exact: true }).click()
  await expect(other.getByPlaceholder('个人访问密钥')).toBeVisible()
  assert.deepEqual(errors, [])
} finally {
  await browser?.close().catch(() => {})
  await stopChild(proc)
  await dispose()
}
console.log(
  'PASS HTTPS · two accounts, shared scripts, personal copies, template and history isolation, logout cancellation, transaction takeover and rollback',
)
