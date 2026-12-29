// A caller can only remove the new, private fixture returned at creation.
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'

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

// First launch of a packaged or translated app can be much slower than
// subsequent interactions. Keep this allowance local to startup.
export async function connectDesktop(child, portFile) {
  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(
        'Desktop application exited during startup (' + (child.signalCode ?? child.exitCode) + ')',
      )
    let port
    try {
      const [first, path] = readFileSync(portFile, 'utf8').split('\n')
      if (path) port = Number(first)
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'EBUSY') throw error
    }
    if (Number.isInteger(port) && port > 0 && port <= 65535) {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
      const context = browser.contexts()[0]
      const page = context.pages()[0] || (await context.waitForEvent('page', { timeout: 30000 }))
      return { browser, page }
    }
    await pause(100)
  }
  throw new Error('Timed out waiting for the test application to start')
}

export async function stopChild(child, grace = 0) {
  if (!child?.pid) return
  const alive = () => child.exitCode === null && child.signalCode === null
  for (let i = 0; alive() && i < grace; i += 100) await pause(100)
  if (!alive()) return
  await new Promise((resolve) => {
    // An Electron process already closing its last window may ignore SIGTERM.
    // Bound teardown for this fixture's own child without hiding test failures.
    const force = setTimeout(() => {
      if (alive()) child.kill('SIGKILL')
    }, 10_000)
    child.once('exit', () => {
      clearTimeout(force)
      resolve()
    })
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
