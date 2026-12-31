// Build both versions into separate folders and run them in sequence with
// one *new*, isolated profile. Never open the user's normal workspace.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { connectDesktop, fixture, stopChild } from './lifecycle.mjs'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { expect } from '@playwright/test'

const mac = process.platform === 'darwin'
const prior = process.env.DBSAIL_PRIOR_EXE
if (!prior || !existsSync(prior)) throw Error('Set DBSAIL_PRIOR_EXE to a trusted previous release')
const fresh = process.env.DBSAIL_EXE
const { path: dir, dispose } = fixture('work', 'upgrade-')
const name = '旧版样例连接',
  script = '跨版本校验',
  note = '保留测试 🚢 00001'
const dbFile = join(dir, '升级数据库.db')
const portFile = join(dir, 'DevToolsActivePort')
// Model the separate folder written by the 0.7.x local web service. This
// entire workspace is a disposable fixture, including the copied SQLite file.
const legacy = join(dir, 'browser', 'users', createHash('sha256').update('local').digest('hex').slice(0, 24))
const legacyPath = join(legacy, 'connections.json')
const legacyFile = join(legacy, 'databases', 'legacy.db')
const legacyName = '浏览器升级样例'
let original
function prepareLegacy() {
  const records = JSON.parse(readFileSync(join(dir, 'workspace', 'connections.json'), 'utf8'))
  const profile = records.find((item) => item.profile.file === dbFile)?.profile
  assert.ok(profile)
  mkdirSync(join(legacy, 'databases'), { recursive: true })
  copyFileSync(dbFile, legacyFile)
  original = JSON.stringify([
    { profile: { ...profile, id: randomUUID(), name: legacyName, database: 'legacy.db', file: legacyFile } },
  ])
  writeFileSync(legacyPath, original, { flag: 'wx', mode: 0o600 })
}
const pgDirectory = process.argv.includes('--pg-directory')
const raw =
  !pgDirectory && process.env.DBSAIL_E2E_CONFIG
    ? JSON.parse(readFileSync(process.env.DBSAIL_E2E_CONFIG, 'utf8'))
    : []
let local = raw.find(
  (c) =>
    c.profile.engine === 'postgres' &&
    c.profile.host === '127.0.0.1' &&
    c.profile.database === 'sailtest' &&
    !c.profile.tls,
)
let vault = false

async function exercise(file, seed, restoredTargets = false) {
  rmSync(portFile, { force: true })
  const env = { ...process.env, DBSAIL_HOME: dir, DBSAIL_DEV: '0', DBSAIL_UI_TEST: '1' }
  const proc = spawn(
    file ? resolve(file) : createRequire(import.meta.url)('electron'),
    [
      ...(file ? [] : ['.']),
      // A fresh, ad-hoc signed application should not ask to open the developer's keychain.
      ...(mac && !local ? ['--use-mock-keychain'] : []),
      '--user-data-dir=' + dir,
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
    ],
    { env, windowsHide: true, stdio: 'ignore' },
  )
  let browser
  const exited = once(proc, 'exit')
  try {
    const desktop = await connectDesktop(proc, portFile)
    browser = desktop.browser
    const { page } = desktop
    await page
      .locator(seed ? '.grid-row' : '.cm-content')
      .first()
      .waitFor({ timeout: 90000 })
    page.setDefaultTimeout(8000)
    const key = (k) => page.keyboard.press(k)
    const title = (t) => page.getByTitle(mac ? t.replaceAll('Ctrl+', '⌘+') : t, { exact: true })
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
      await key('ControlOrMeta+s')
      const field = input('脚本名称')
      await field.fill(title)
      await expect(field).toHaveValue(title)
      await field.press('Enter')
      await expect(dialog()).toHaveCount(0)
      await expect(page.locator('.tab.active')).toContainText(title)
    }
    if (restoredTargets) {
      await page.locator('.tab').filter({ hasText: '旧版登录测试' }).click()
      await expect(editor()).toContainText('current_database()')
      await expect(page.locator('.source-schema')).toContainText('postgres / public')
      await key('ControlOrMeta+Enter')
      await expect(page.locator('.grid-row .cell').nth(1)).toHaveText('postgres')
      await button('收藏夹').click()
      await page.locator('.favorite button').first().click()
      await expect(page.locator('.source-schema')).toContainText('accounts / public')
      await expect(page.locator('.grid-row .cell').first()).toHaveText('71')
      await button('脚本库').click()
      await page.locator('.script-item').filter({ hasText: '旧版登录测试' }).click()
      await expect(page.locator('.source-schema')).toContainText('postgres / public')
      await expect(page.locator('.dialog')).toHaveCount(0)
      console.log('PASS former default, stored SQL and favorite still have the correct targets after restart')
    } else if (seed) {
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
        if (pgDirectory) assert.ok(vault, 'This upgrade check requires the encrypted system vault')
        if (vault) await remember.click()
        await button('保存并连接').click()
        // The sample SQLite tab already has a visible schema during connection.
        await expect(page.locator('.source-picker')).toContainText('旧版凭据')
        await expect(page.locator('.source-schema')).toBeVisible()
        await type('SELECT 42002 AS migrated, current_database() AS db;')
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
      await key('ControlOrMeta+Enter')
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
      if (!pgDirectory) {
        await title('打开浏览器工作区').click({ button: 'right' })
        await expect(dialog().getByRole('button', { pressed: true })).toContainText('同步桌面连接')
        for (const text of ['已合并 1 个连接，重复 0 个', '已合并 0 个连接，重复 1 个']) {
          await button('合并原浏览器连接').click()
          await button('合并连接').click()
          await expect(dialog()).toContainText(text)
        }
        // Test the packaged ASAR's web assets without opening the system
        // browser or exposing the sign-in link to the test renderer.
        await button('启动服务').click()
        await expect(dialog().getByText('服务运行中', { exact: true })).toBeVisible()
        const origin = await dialog().locator('.workspace-address code').innerText()
        assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
        const home = await fetch(origin)
        assert.equal(home.status, 200)
        const entry = (await home.text()).match(/<script[^>]+src="([^"]+\.js)"/)?.[1]
        assert.ok(entry)
        const scriptUrl = new URL(entry, origin)
        assert.equal(scriptUrl.origin, origin)
        const asset = await fetch(scriptUrl)
        assert.equal(asset.status, 200)
        await asset.arrayBuffer()
        const api = await fetch(origin + '/api', {
          method: 'POST',
          headers: { origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'init' }),
        })
        assert.equal(api.status, 401)
        await api.text()
        await button('停止服务').click()
        await dialog().getByRole('button', { name: '停止服务', exact: true }).click()
        await expect(dialog().getByText('已停止', { exact: true })).toBeVisible()
        await dialog().getByRole('button', { name: '关闭', exact: true }).last().click()
        await expect(page.locator('.connection-node').filter({ hasText: legacyName })).toHaveCount(1, {
          timeout: 12000,
        })
        assert.equal(readFileSync(legacyPath, 'utf8'), original)
        const file = new DatabaseSync(legacyFile, { readOnly: true })
        try {
          assert.equal(file.prepare('SELECT note FROM upgrade_fixture').get().note, note)
        } finally {
          file.close()
        }
        console.log(
          'PASS legacy browser migration via the desktop UI, duplicate detection and unchanged original data',
        )
      }
      await button('查询历史').click()
      await expect(page.locator('.pane-list')).toContainText('upgrade_fixture')
      await expect(page.locator('.pane-list')).not.toContainText('未执行的草稿')
      await button('脚本库').click()
      await expect(page.locator('.script-item').filter({ hasText: script })).toHaveCount(1)
      await page.locator('.tab').filter({ hasText: script }).click()
      await expect(editor()).toContainText('SELECT note FROM upgrade_fixture;')
      await key('ControlOrMeta+Enter')
      await expect(page.locator('.grid-row').first()).toContainText(note)
      // Verify that the upgraded binary loads its new query tools as well.
      await button('结果工具').click()
      await page.getByRole('menuitem', { name: '固定当前结果' }).click()
      await expect(page.locator('.results-menu b')).toHaveText('1')
      await title('新建查询  Ctrl+T').click()
      await type("SELECT '新版 SQL' AS note;")
      await key('ControlOrMeta+Enter')
      await expect(page.locator('.grid-row').first()).toContainText('新版 SQL')
      await button('结果工具').click()
      await page.getByRole('menuitem', { name: '与固定结果比对' }).click()
      await expect(page.locator('.diff-choices')).toContainText('已变更 1')
      await expect(page.locator('.grid-row').first()).toContainText(note)
      await expect(page.locator('.grid-row').nth(1)).toContainText('新版 SQL')
      if (vault) {
        await page.locator('.tab').filter({ hasText: '旧版登录测试' }).click()
        await key('ControlOrMeta+Enter')
        await expect(page.locator('.grid-row').first()).toContainText('42002')
        if (pgDirectory) {
          const rail = page.locator('nav.rail button').first()
          if (!(await rail.evaluate((el) => el.classList.contains('active')))) await rail.click()
          const source = page
            .locator('.tree-group')
            .filter({ has: page.locator('.connection-node').filter({ hasText: '旧版凭据' }) })
          await expect(source.locator('.connection-node .pg-count')).toHaveText('4 / 4')
          await source.locator('.pg-database [aria-label="accounts"]').click()
          await expect(source.locator('.tree-object[title=customers]')).toHaveCount(1)
          await expect(page.locator('.source-schema')).toContainText('postgres / public')
          await expect(page.locator('.dialog')).toHaveCount(0)
          await source.locator('.tree-object[title=customers] .tree-title').dblclick()
          await expect(page.locator('.grid-row .cell').first()).toHaveText('71')
          await expect(page.locator('.connection-node')).toHaveCount(3)
          console.log('PASS upgraded PostgreSQL source, reused encrypted credentials across databases')
          const menu = (text) => page.locator('.pop-menu button').filter({ hasText: text }).first()
          await source.locator('.tree-object[title=customers]').click({ button: 'right' })
          await menu('添加到收藏夹').click()
          await source.locator('.connection-node').click({ button: 'right' })
          await menu('编辑连接').click()
          await dialog().locator('input[list=databases]').fill('accounts')
          await button('保存并连接').click()
          await expect(page.locator('.source-schema')).toContainText('accounts / public')
          await expect(dialog()).toHaveCount(0)
          await page.locator('.tab').filter({ hasText: '旧版登录测试' }).click()
          await expect(page.locator('.source-schema')).toContainText('postgres / public')
          await key('ControlOrMeta+Enter')
          await expect(page.locator('.grid-row .cell').nth(1)).toHaveText('postgres')
          console.log('PASS changing default database preserves open SQL and uses the previous database')
        }
      }
    }
    // Wait for the workbench to be idle. Another foreground application can
    // take keyboard focus while an old packaged build is being exercised.
    await expect(page.locator('.dialog,.loading-line')).toHaveCount(0)
    try {
      if (mac) await page.evaluate(() => window.dbsail.action('close'))
      else await title('退出').click()
    } catch (error) {
      if (!page.isClosed()) throw error
    }
    // On macOS an extracted app can take longer to finish closing than its window.
    const deadline = Date.now() + (mac ? 60_000 : 18_000)
    while (proc.exitCode === null && proc.signalCode === null && Date.now() < deadline) {
      if (
        !page.isClosed() &&
        (await page
          .locator('.dialog')
          .isVisible()
          .catch(() => false))
      ) {
        throw Error(
          'Unexpected exit prompt: ' +
            (await page
              .locator('.dialog')
              .innerText()
              .catch(() => '')),
        )
      }
      await pause(150)
    }
    assert.equal(proc.exitCode, 0, (seed ? 'Prior' : 'Upgraded') + ' application must exit normally')
  } finally {
    await stopChild(proc)
    await exited
    await browser?.close().catch(() => {})
  }
}
try {
  const db = new DatabaseSync(dbFile)
  db.exec('CREATE TABLE upgrade_fixture(note TEXT)')
  db.prepare('INSERT INTO upgrade_fixture VALUES(?)').run(note)
  db.close()
  const upgrade = async () => {
    await exercise(prior, true)
    console.log('Old application saved settings and exited')
    if (!pgDirectory) prepareLegacy()
    await exercise(fresh, false)
    if (pgDirectory) await exercise(fresh, false, true)
  }
  if (pgDirectory) {
    const { cluster } = await import('./engines/postgres.mjs')
    await cluster(async ({ port, password }) => {
      local = {
        profile: { host: '127.0.0.1', port, user: 'analyst', database: 'postgres', schema: 'public' },
        password,
      }
      await upgrade()
    })
  } else await upgrade()
} finally {
  await dispose()
}
console.log(
  'PASS upgrade · connection, SQLite data, script, history, theme, unexecuted draft and cross-tab result comparison' +
    (vault ? ', system-encrypted PostgreSQL credentials' : ''),
)
