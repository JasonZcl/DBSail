// Build both versions into separate folders and run them in sequence with
// one *new*, isolated profile. Never open the user's normal workspace.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { fixture } from './e2e-lifecycle.mjs'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'

const prior = process.env.DBSAIL_PRIOR_EXE
if (!prior || !existsSync(prior)) throw Error('Set DBSAIL_PRIOR_EXE to a trusted previous release')
const fresh = process.env.DBSAIL_EXE
const { path: dir, dispose } = fixture('work', 'upgrade-')
const name = '旧版样例连接',
  script = '跨版本校验',
  note = '保留测试 🚢 00001'
const dbFile = join(dir, '升级数据库.db')
const portFile = join(dir, 'DevToolsActivePort')
const raw = process.env.DBSAIL_E2E_CONFIG
  ? JSON.parse(readFileSync(process.env.DBSAIL_E2E_CONFIG, 'utf8'))
  : []
const local = raw.find(
  (c) =>
    c.profile.engine === 'postgres' &&
    c.profile.host === '127.0.0.1' &&
    c.profile.database === 'sailtest' &&
    !c.profile.tls,
)
let vault = false

async function exercise(file, seed) {
  rmSync(portFile, { force: true })
  const env = { ...process.env, DBSAIL_HOME: dir, DBSAIL_DEV: '0', DBSAIL_UI_TEST: '1' }
  const proc = spawn(
    file ? resolve(file) : createRequire(import.meta.url)('electron'),
    [
      ...(file ? [] : ['.']),
      '--user-data-dir=' + dir,
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
    ],
    { env, windowsHide: true, stdio: 'ignore' },
  )
  let browser
  const exited = once(proc, 'exit')
  try {
    let port
    for (let i = 0; i < 200 && !port; i++) {
      if (proc.exitCode !== null) throw Error('App exited during launch')
      try {
        port = Number(readFileSync(portFile, 'utf8').split('\n')[0])
      } catch {}
      if (!port) await pause(100)
    }
    assert.ok(port)
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
    const ctx = browser.contexts()[0],
      page = ctx.pages()[0] || (await ctx.waitForEvent('page', { timeout: 10000 }))
    page.setDefaultTimeout(8000)
    const key = (k) => page.keyboard.press(k)
    const title = (t) => page.getByTitle(t, { exact: true })
    const dialog = () => page.locator('.dialog').last()
    const input = (label) => dialog().getByLabel(label, { exact: true })
    const button = (label) => page.getByRole('button', { name: label, exact: true })
    const editor = () => page.locator('.cm-content')
    const type = async (text) => {
      await editor().click()
      await key('ControlOrMeta+a')
      await page.keyboard.insertText(text)
      await expect(editor()).toContainText(text)
    }
    const save = async (title) => {
      await key('Control+s')
      const field = input('脚本名称')
      await field.fill(title)
      await expect(field).toHaveValue(title)
      await field.press('Enter')
      await expect(dialog()).toHaveCount(0)
      await expect(page.locator('.tab.active')).toContainText(title)
    }
    if (seed) {
      await expect(page.locator('.grid-row').first()).toContainText('林知夏')
      assert.ok(existsSync(join(dir, 'workspace', 'sail-demo.db')))
      if (local) {
        await title('新建连接').click()
        await dialog().getByText('PostgreSQL', { exact: true }).click()
        const p = local.profile
        await input('连接名称').fill('旧版凭据')
        await input('主机').fill(p.host)
        await input('端口').fill(String(p.port))
        await input('用户名').fill(p.user)
        await dialog().getByPlaceholder('输入密码', { exact: true }).fill(local.password)
        await dialog().locator('input[list="databases"]').fill(p.database)
        await dialog()
          .locator('input[list="schemas"]')
          .fill(p.schema || 'public')
        const remember = dialog().getByRole('switch', { name: /记住密码/ })
        vault = await remember.isEnabled()
        if (vault) await remember.click()
        await button('保存并连接').click()
        // The sample SQLite tab already has a visible schema during connection.
        await expect(page.locator('.source-picker')).toContainText('旧版凭据')
        await expect(page.locator('.source-schema')).toBeVisible()
        await type('SELECT 42002 AS migrated;')
        await save('旧版登录测试')
        assert.equal(
          readFileSync(join(dir, 'workspace', 'connections.json'), 'utf8').includes(local.password),
          false,
        )
      }
      await title('新建连接').click()
      await dialog().getByText('SQLite', { exact: true }).click()
      await input('连接名称').fill(name)
      await dialog().getByPlaceholder('选择本机数据库文件').fill(dbFile)
      await button('保存并连接').click()
      await expect(page.locator('.source-picker')).toContainText(name)
      await expect(page.locator('.source-schema')).toBeVisible()
      await type('SELECT note FROM upgrade_fixture;')
      await key('Control+Enter')
      await expect(page.locator('.grid-row').first()).toContainText(note)
      await save(script)
      await title('新建查询  Ctrl+T').click()
      await type("SELECT '未执行的草稿' AS note;")
      await button('设置').click()
      await dialog().getByText('深色', { exact: true }).click()
      await dialog().getByText('完成', { exact: true }).click()
      await pause(500)
    } else {
      await expect(editor()).toContainText('未执行的草稿')
      await expect(page.locator('.grid-row')).toHaveCount(0)
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect(page.locator('.tree-scroll')).toContainText(name)
      await button('查询历史').click()
      await expect(page.locator('.pane-list')).toContainText('upgrade_fixture')
      await expect(page.locator('.pane-list')).not.toContainText('未执行的草稿')
      await button('脚本库').click()
      await expect(page.locator('.script-item').filter({ hasText: script })).toHaveCount(1)
      await page.locator('.tab').filter({ hasText: script }).click()
      await expect(editor()).toContainText('SELECT note FROM upgrade_fixture;')
      await key('Control+Enter')
      await expect(page.locator('.grid-row').first()).toContainText(note)
      if (vault) {
        await page.locator('.tab').filter({ hasText: '旧版登录测试' }).click()
        await key('Control+Enter')
        await expect(page.locator('.grid-row').first()).toContainText('42002')
      }
    }
    // The native window can close before CDP acknowledges the Enter keyup.
    await title('退出')
      .press('Enter')
      .catch((error) => {
        if (!page.isClosed()) throw error
      })
    for (let i = 0; i < 65 && proc.exitCode === null; i++) await pause(90)
    assert.equal(proc.exitCode, 0, 'Application must exit normally')
  } finally {
    if (proc.exitCode === null) proc.kill()
    await exited
    await browser?.close().catch(() => {})
  }
}
try {
  const db = new DatabaseSync(dbFile)
  db.exec('CREATE TABLE upgrade_fixture(note TEXT)')
  db.prepare('INSERT INTO upgrade_fixture VALUES(?)').run(note)
  db.close()
  await exercise(prior, true)
  console.log('Old application saved settings and exited')
  await exercise(fresh, false)
} finally {
  await dispose()
}
console.log(
  'PASS upgrade · connection, SQLite data, script, history, theme, unexecuted draft' +
    (vault ? ', system-encrypted PostgreSQL credentials' : ''),
)
