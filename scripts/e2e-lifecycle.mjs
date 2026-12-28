// A caller can only remove the new, private fixture returned at creation.
import { mkdirSync, mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { expect } from '@playwright/test'

export function fixture(base, prefix) {
  const parent = resolve(base)
  mkdirSync(parent, { recursive: true })
  const path = mkdtempSync(join(parent, prefix))
  return {
    path,
    async dispose() {
      if (dirname(path) !== parent || !path.startsWith(join(parent, prefix)))
        throw new Error('Invalid temporary workspace')
      // Windows may retain handles to the last SQLite WAL or Chromium log
      // briefly after the owning child has closed.
      await rm(path, { recursive: true, force: true, maxRetries: 14, retryDelay: 140 })
    },
  }
}

export async function stopChild(child, grace = 0) {
  if (!child?.pid) return
  const alive = () => child.exitCode === null && child.signalCode === null
  for (let i = 0; alive() && i < grace; i += 100) await pause(100)
  if (!alive()) return
  await new Promise((resolve) => {
    child.once('exit', resolve)
    child.kill()
  })
}

export async function requestLogout(page) {
  await page.locator('.menubar').getByText('文件', { exact: true }).click()
  await page.getByText('退出登录', { exact: true }).click()
}
export async function logout(page) {
  await requestLogout(page)
  await expect(page.getByPlaceholder('个人访问密钥')).toBeVisible()
}
