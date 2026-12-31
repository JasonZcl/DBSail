import { chromium, expect } from '@playwright/test'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { fixture } from './lifecycle.mjs'
import { startWeb } from '../../src/server/web/http.ts'
import { spawnNode } from '../../src/server/bridge.ts'
import { blankProfile } from '../../src/shared/model.ts'

const dir = resolve('work', 'e2e-workspace')
const { path: root, dispose } = fixture(dir, 'test-')
const users = {
  operator: randomBytes(32).toString('base64url'),
  writer: randomBytes(32).toString('base64url'),
}
const site = await startWeb({
  root,
  users,
  admins: ['operator'],
  spawn: spawnNode,
  hosts: ['db.invalid:5432'],
})
const errors = []
let browser, admin, writer
const dialog = (p) => p.locator('.dialog').last()
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const pop = (p, name) => p.locator('.pop-menu button').filter({ hasText: name }).first()
const snap = async (p, name) => p.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
async function create(token, profile) {
  const res = await fetch(site.origin + '/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ method: 'save', payload: { profile, create: !!profile.file } }),
  })
  const data = await res.json()
  assert.ok(data.ok, data.error)
  return data.data
}
async function page(width = 1280, height = 820) {
  const p = await browser.newPage({ viewport: { width, height } })
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(8500)
  return p
}
async function sign(p, key) {
  await p.goto(site.origin)
  await p.getByPlaceholder('个人访问密钥').fill(key)
  await btn(p, '进入工作区').click()
  await expect(p.locator('.grid-row').first()).toBeVisible()
}
async function review() {
  await writer.keyboard.press('ControlOrMeta+Enter')
  const phrase = await dialog(writer).locator('label bdi').last().textContent()
  await dialog(writer).getByLabel('确认生产目标').fill(phrase)
  await btn(dialog(writer), '送审或执行已批准的 SQL').click()
}
try {
  await create(users.writer, {
    ...blankProfile('sqlite'),
    name: 'review example',
    file: 'approval.db',
    env: 'prod',
  })
  await create(users.operator, { ...blankProfile('postgres'), host: 'db.invalid', name: 'Records' })
  browser = await chromium.launch({ channel: process.env.DBSAIL_CHROME || 'chrome', headless: true })
  admin = await page()
  writer = await page(1024, 690)
  await sign(admin, users.operator)
  await sign(writer, users.writer)
  await admin.locator('.web-badge').click()
  await expect(dialog(admin)).toContainText('部署管理员')
  await snap(admin, 'accounts')
  await btn(admin, '共享数据源').click()
  await dialog(admin).getByText('writer', { exact: true }).click()
  await btn(admin, '分发连接').click()
  await btn(dialog(admin), '确认分发').click()
  await expect(btn(admin, '撤销分发')).toBeVisible()
  await expect(writer.locator('.connection-node .tree-title').filter({ hasText: 'Records' })).toBeVisible({
    timeout: 10000,
  })
  await snap(admin, 'sources')
  await writer.locator('.tree-title').filter({ hasText: 'review example' }).click({ button: 'right' })
  await pop(writer, '新建查询').click()
  await writer.locator('.cm-content').click()
  await writer.keyboard.insertText('CREATE TABLE approved_orders (id integer);')
  await review()
  await expect(dialog(writer)).toContainText('待审批')
  await writer.keyboard.press('Escape')
  await btn(admin, '刷新').click()
  await admin.locator('.team-tabs button').filter({ hasText: 'SQL 审批' }).click()
  await expect(btn(admin, '批准一次')).toBeVisible()
  await snap(admin, 'review')
  await btn(admin, '批准一次').click()
  await btn(dialog(admin), '确认').click()
  await expect(dialog(admin)).toContainText('已批准')
  await review()
  await expect(writer.locator('.tree-scroll')).toContainText('approved_orders')
  await btn(admin, '操作审计').click()
  await expect(admin.locator('.audit-rows')).toContainText('CREATE')
  await snap(admin, 'audit')
  await admin.keyboard.press('Escape')
  await btn(admin, '结果工具').click()
  await pop(admin, '保存到仪表板').click()
  await dialog(admin).getByLabel('报表名称').fill('订单分析')
  await dialog(admin).getByLabel('展示方式').selectOption('bar')
  await dialog(admin).getByLabel('前 N 行').fill('6')
  await snap(admin, 'save-report')
  await btn(dialog(admin), '保存报表').click()
  await expect(admin.locator('.report-card')).toContainText('订单分析')
  await snap(admin, 'dashboard')
  await admin.keyboard.press('Escape')
  await admin.reload()
  await btn(admin, '报表仪表板').click()
  await admin.locator('.report-card').click()
  await btn(admin, '分享只读结果').click()
  await dialog(admin).getByText('我已检查选中列和数据，确认可分享。').click()
  await btn(admin, '生成只读链接').click()
  const url = await dialog(admin).getByLabel('只读链接', { exact: true }).inputValue()
  const view = await page()
  try {
    await view.goto(url)
  } catch {
    throw Error('Snapshot navigation failed')
  }
  await view.getByPlaceholder('个人访问密钥').fill(users.writer)
  await btn(view, '查看只读结果').click()
  await expect(view.locator('.shared-page')).toContainText('订单分析')
  await expect(view.locator('.rail')).toHaveCount(0)
  await snap(view, 'shared')
  await btn(admin, '管理分享').click()
  await btn(admin, '撤销分享').click()
  await btn(dialog(admin), '撤销分享').click()
  await expect(dialog(admin)).toContainText('没有有效的分享链接')
  await view.reload()
  await expect(view.locator('.shared-page')).toContainText('分享已撤销或过期')
  await admin.keyboard.press('Escape')
  await admin.locator('.language-button').click()
  await admin.getByTitle('Switch theme', { exact: true }).click()
  await admin.locator('.web-badge').click()
  await expect(dialog(admin)).toContainText('Members & roles')
  await snap(admin, 'team-en-dark')
  assert.deepEqual(errors, [])
  console.log(
    'Team admin, publication, reviewed SQL, audit, dashboard, signed-in read-only share, revocation, English and dark UI passed.',
  )
} catch (e) {
  if (admin) await snap(admin, 'failed-admin').catch(() => {})
  if (writer) await snap(writer, 'failed-writer').catch(() => {})
  if (errors.length) console.error(errors)
  throw e
} finally {
  await browser?.close()
  await site.close()
  await dispose()
}
