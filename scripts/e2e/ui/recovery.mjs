import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'

export async function testRecovery({ page, desktop, dir, stage, typeSql, key, cell, snap }) {
  const root = desktop ? join(dir, 'workspace') : join(dir, 'users', readdirSync(join(dir, 'users'))[0])
  const files = ['history.json', 'scripts.json', 'templates.json']
  const set = (name, contents) => writeFileSync(join(root, name), contents)
  stage('损坏历史、脚本和模板不阻塞查询，恢复后原标签及编辑不丢失')
  const raw = '[{"broken":true}]'
  for (const name of files) set(name, raw)
  await page.reload()
  const banner = page.locator('.storage-banner')
  for (const name of files) await expect(banner).toContainText(name)
  await expect(banner).not.toContainText('broken')
  await expect(banner.getByText('打开数据目录')).toHaveCount(desktop ? 1 : 0)
  await typeSql("SELECT 'check-recovery' AS status")
  await key('ControlOrMeta+Enter')
  await expect(cell(0)).toHaveText('check-recovery')
  for (const name of files) assert.equal(readFileSync(join(root, name), 'utf8'), raw)
  await snap('workspace-recovery')
  set('history.json', '[]')
  await banner.getByRole('button', { name: '重试', exact: true }).click()
  await expect(banner).not.toContainText('history.json')
  await expect(banner).toContainText('scripts.json')
  set('scripts.json', '[]')
  set('templates.json', '[]')
  await banner.getByRole('button', { name: '重试', exact: true }).click()
  await expect(banner).toHaveCount(0)
  await expect(page.locator('.cm-content')).toContainText('check-recovery')
  await key('ControlOrMeta+Enter')
  await expect.poll(() => JSON.parse(readFileSync(join(root, 'history.json'), 'utf8')).length).toBe(1)
  stage('连接清单损坏时保留原件并停止进入，修复后重试')
  set('connections.json', raw)
  await page.reload()
  await expect(page.locator('.gate .inline-error')).toContainText('connections.json')
  await expect(page.locator('.app-main')).toHaveCount(0)
  assert.equal(readFileSync(join(root, 'connections.json'), 'utf8'), raw)
  set('connections.json', '[]')
  await page.locator('.gate').getByText('重试', { exact: true }).click()
  await expect(page.locator('.cm-content')).toContainText('check-recovery')
  await expect(page.locator('.grid-row')).toHaveCount(0)
  assert.equal(JSON.parse(readFileSync(join(root, 'history.json'), 'utf8')).length, 1)
}
