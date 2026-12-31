// Cross-client exercise with two real renderers and a disposable SQLite file.
// Intercept the external launch to keep the user's personal browser untouched.
import { chromium, expect, _electron } from '@playwright/test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fixture } from './lifecycle.mjs'
import assert from 'node:assert/strict'
const out = resolve('work', 'e2e-sync')
const { path: root, dispose } = fixture(out, 'profile-')
let app, browser, desktop, web
const errors = []
const button = (p, name) => p.getByRole('button', { name, exact: true })
const dialog = (p) => p.locator('.dialog').last()
const connection = (p, name) => p.locator('.connection-node .tree-title').filter({ hasText: name })
const menu = (p, name) => p.locator('.pop-menu button').filter({ hasText: name }).first()
const watch = (p) => {
  p.setDefaultTimeout(12000)
  p.on('pageerror', (e) => errors.push(e.message))
}
try {
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: ['.', '--user-data-dir=' + root],
    env: { ...process.env, DBSAIL_HOME: root, DBSAIL_UI_TEST: '1', DBSAIL_DEV: '0' },
  })
  desktop = await app.firstWindow()
  watch(desktop)
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url) => {
      globalThis.localLink = url
    }
  })
  await desktop.locator('.menubar').getByText('文件', { exact: true }).click()
  await menu(desktop, '管理浏览器工作区').click()
  await expect(button(desktop, '启动服务')).toBeVisible()
  await button(desktop, '启动服务').click()
  await expect(dialog(desktop).getByText('服务运行中')).toBeVisible()
  await desktop.screenshot({ path: join(out, 'service.png') })
  await button(dialog(desktop), '打开浏览器工作区').click()
  await expect.poll(() => app.evaluate(() => !!globalThis.localLink)).toBe(true)
  const open = async () => {
    const link = await app.evaluate(() => globalThis.localLink)
    // Avoid including the URL in test output on navigation failure.
    try {
      await web.goto(link)
    } catch {
      throw Error('Browser workspace did not open')
    }
    await expect(connection(web, 'Sail Demo')).toBeVisible()
    assert.equal(new URL(web.url()).hash, '')
  }
  browser = await chromium.launch({ channel: process.env.DBSAIL_CHROME || 'chrome', headless: true })
  web = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  watch(web)
  await open()
  await expect(web.locator('.web-badge')).toHaveText('桌面连接同步中')
  await desktop.keyboard.press('Escape')
  if (process.argv.includes('--relational')) {
    const entries = JSON.parse(readFileSync(process.env.DBSAIL_E2E_CONFIG, 'utf8'))
    for (const input of entries) {
      const { engine } = input.profile
      const title = 'Fixture ' + engine
      assert.equal(input.profile.host, '127.0.0.1')
      const saved = await desktop.evaluate(async (args) => window.dbsail.request('save', args, 'zh-CN'), {
        ...input,
        profile: { ...input.profile, name: title },
        remember: true,
      })
      assert.ok(saved.ok, saved.error)
      assert.ok(saved.data.hasPassword)
      assert.ok(!JSON.stringify(saved).includes(input.password))
      const target = connection(web, title)
      await expect(target).toBeVisible({ timeout: 11000 })
      await target.click({ button: 'right' })
      await menu(web, '新建查询').click()
      await web.locator('.cm-content').click()
      await web.keyboard.insertText('SELECT 42808 AS workflow_example')
      await web.keyboard.press('ControlOrMeta+Enter')
      await expect(web.locator('.grid-body .grid-row').first()).toContainText('42808', { timeout: 15000 })
      if (engine === 'postgres') {
        const scope = web.locator('.source-schema')
        await scope.click()
        await dialog(web).getByLabel('目标数据库').selectOption('warehouse')
        const schema = dialog(web).getByLabel('目标架构')
        await expect(schema).toHaveValue('public')
        await schema.selectOption('reports')
        await dialog(web).getByText('切换当前查询', { exact: true }).click()
        await expect(scope).toContainText('warehouse / reports')
        await web.locator('.cm-content').click()
        await web.keyboard.press('ControlOrMeta+a')
        await web.keyboard.insertText('SELECT current_database(), current_schema(), id FROM customers')
        await web.keyboard.press('ControlOrMeta+Enter')
        const cells = web.locator('.grid-body .grid-row').first().locator('.cell')
        await expect(cells.first()).toHaveText('warehouse')
        await expect(cells.nth(1)).toHaveText('reports')
        await expect(cells.nth(2)).toHaveText('73')
        await expect(connection(web, title)).toHaveCount(1)
        await expect(connection(desktop, title)).toHaveCount(1)
        const original = JSON.parse(readFileSync(join(root, 'workspace', 'connections.json'), 'utf8'))
        assert.equal(
          original.find(({ profile: p }) => p.id === saved.data.id)?.profile.database,
          input.profile.database,
        )
        await web.screenshot({ path: join(out, 'postgres.png') })
        console.log(
          'PASS paired PostgreSQL database and schema switch reused credentials, kept the original desktop target and created no duplicate',
        )
      }
      await target.click({ button: 'right' })
      await menu(web, '编辑连接').click()
      const revised = title + ' linked'
      await dialog(web).getByLabel('连接名称', { exact: true }).fill(revised)
      await dialog(web).getByText('保存并连接').click()
      await expect(connection(desktop, revised)).toBeVisible({ timeout: 11000 })
      const fromWeb = await desktop.evaluate(
        async (id) => window.dbsail.request('connect', { id }, 'zh-CN'),
        saved.data.id,
      )
      assert.ok(fromWeb.ok, fromWeb.error)
      assert.ok(!readFileSync(join(root, 'workspace', 'connections.json'), 'utf8').includes(input.password))
      console.log(
        engine + ' paired query and reverse update passed. OS vault active: ' + !!saved.data.remembered,
      )
    }
  }
  await web.getByTitle('新建连接', { exact: true }).click()
  await dialog(web).getByText('SQLite', { exact: true }).click()
  await dialog(web).getByPlaceholder('project.db').fill('synced.db')
  await dialog(web).getByText('创建并连接').click()
  await expect(web.locator('.source-picker')).toContainText('synced.db')
  await web.locator('.cm-content').click()
  await web.keyboard.press('ControlOrMeta+a')
  await web.keyboard.insertText('SELECT 428 AS draft_to_keep')
  await expect(connection(desktop, 'synced.db')).toBeVisible({ timeout: 12000 })
  await connection(desktop, 'synced.db').click({ button: 'right' })
  await menu(desktop, '编辑连接').click()
  await dialog(desktop).getByLabel('连接名称', { exact: true }).fill('Browser + Desktop')
  await dialog(desktop).getByText('保存并连接').click()
  await expect(connection(web, 'Browser + Desktop')).toBeVisible({ timeout: 12000 })
  await expect(web.locator('.cm-content')).toContainText('draft_to_keep')
  await web.screenshot({ path: join(out, 'linked.png') })
  await connection(desktop, 'Browser + Desktop').click({ button: 'right' })
  await menu(desktop, '移除连接').click()
  await button(dialog(desktop), '移除').click()
  await expect(connection(web, 'Browser + Desktop')).toHaveCount(0, { timeout: 12000 })
  await expect(web.locator('.cm-content')).toContainText('draft_to_keep')
  await expect(web.locator('.schema-notice')).toContainText('请重新选择查询连接')
  await web.reload()
  await expect(web.locator('.cm-content')).toContainText('draft_to_keep')
  await expect(web.locator('.run-button button').first()).toBeDisabled()
  await web.keyboard.press('ControlOrMeta+Enter')
  await expect(web.locator('.grid-body')).toHaveCount(0)
  await desktop.getByTitle('打开浏览器工作区', { exact: true }).click({ button: 'right' })
  await button(dialog(desktop), '停止服务').click()
  await button(dialog(desktop), '停止服务').click()
  await expect(dialog(desktop).getByText('已停止')).toBeVisible()
  await dialog(desktop).getByText('独立模式', { exact: true }).click()
  await expect(dialog(desktop).getByRole('button', { pressed: true })).toContainText('独立模式')
  assert.deepEqual(errors, [])
  console.log(
    'Passed desktop browser launch, bidirectional sync, deletion, draft recovery, stop and independent mode.',
  )
} catch (error) {
  await desktop?.screenshot({ path: join(out, 'desktop-failed.png') }).catch(() => {})
  await web?.screenshot({ path: join(out, 'browser-failed.png') }).catch(() => {})
  if (errors.length) console.error(errors)
  throw error
} finally {
  await browser?.close()
  await app?.close()
  await dispose()
}
