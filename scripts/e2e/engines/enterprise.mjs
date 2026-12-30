// A synthetic directory is mounted only in the ephemeral Playwright context.
// All other requests use the isolated local web server as in the standard suite.
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { simulatedDirectory } from '../../../tests/fixtures/enterpriseFixture.ts'
import { sourceId, resolveTarget } from '../../../src/shared/connections/connectionScope.ts'
import { blankProfile } from '../../../src/shared/model.ts'

export async function enterpriseCatalog({ page, stage, snap, key, dialog, typeSql }) {
  const entries = ['sqlserver', 'oracle'].map((engine) => ({
    ...blankProfile(engine),
    name: 'QA ' + engine,
    id: 'qa-' + engine,
    database: 'catalog',
    schema: 'Home',
    host: 'example.invalid',
    readOnly: true,
  }))
  const extra = Array.from({ length: 125 }, (_, i) => 'archive_' + i)
  const calls = []
  let protect = false
  const rejected = []
  const directory = async (route) => {
    const { method, payload } = route.request().postDataJSON()
    if (method === 'init') {
      const response = await route.fetch()
      const packet = await response.json()
      packet.data.profiles.push(...entries)
      return route.fulfill({ json: packet })
    }
    if (protect && method === 'execute') {
      rejected.push('Unexpected SQL from tree shortcut')
      return route.fulfill({ json: { ok: false, error: 'Unexpected execution' } })
    }
    const id = payload?.id
    const root = typeof id === 'string' && entries.find((p) => p.id === sourceId(id))
    if (!root) return route.continue()
    calls.push(method)
    try {
      const p = resolveTarget(root, id)
      assert.ok(p)
      const { session, browse, mssql } = simulatedDirectory(
        (method === 'pgBrowse' || method === 'searchObjects') && p.engine === 'sqlserver'
          ? { ...p, database: payload.database }
          : p,
      )
      const send = (data) => {
        if (mssql && data?.directory) data.directory.databases.push(...extra)
        return route.fulfill({ json: { ok: true, data } })
      }
      if (method === 'connect' || method === 'catalog') {
        const c = await session.refresh()
        if (mssql) c.defaultSchema = 'Home'
        c.version = 'Simulated catalog'
        return send(c)
      }
      if (method === 'pgBrowse') return send(await browse(payload))
      if (method === 'searchObjects') return send((await browse({ ...payload, matchesOnly: true })).matches)
      if (method === 'disconnect') return send()
      throw Error('Unexpected request ' + method)
    } catch (e) {
      rejected.push(e.message)
      return route.fulfill({ json: { ok: false, error: e.message } })
    }
  }
  await page.route('**/api', directory)
  try {
    await page.reload()
    const d = dialog()
    const scope = page.locator('.source-schema')
    const peer = simulatedDirectory(entries[0]).schema
    for (const root of entries) {
      const mssql = root.engine === 'sqlserver'
      stage(root.engine + ' · 模拟目录，单一数据源、架构限定和跨架构定位')
      const src = page.locator('.connection-node').filter({ hasText: root.name })
      await src.click()
      const current = page.locator('.connection-node.current + .schema-tree')
      if (mssql) {
        await expect(current.locator('.pg-database .pg-expand')).toHaveCount(101)
        await expect(current.getByRole('button', { name: 'catalog', exact: true })).toBeVisible()
        assert.equal(calls.filter((m) => m === 'pgBrowse').length, 0)
      }
      const branch = current.locator('.pg-schema-node').filter({ hasText: peer })
      const expand = branch.locator('.pg-schema .pg-expand')
      await expect(expand.locator('small')).toHaveAttribute('aria-label', '1 张表 · 1 个视图')
      await expand.click()
      await expect(branch.locator('.tree-object')).toContainText(['Accounts'])
      await expect(branch.locator('.group-name small')).toHaveText(['1', '1'])
      protect = true
      const editorTarget = await scope.innerText()
      const searches = calls.filter((m) => m === 'searchObjects').length
      await branch.locator('.pg-schema').click({ button: 'right' })
      await page.locator('.pop-menu button').filter({ hasText: '在此架构中搜索' }).click()
      await expect(d.getByLabel('搜索范围')).toHaveValue('current')
      await d.getByLabel('对象类型').selectOption('view')
      await d.getByLabel('精确匹配').check()
      await d.getByLabel('对象名称').fill('Inventory')
      await d.getByLabel('对象名称').press('Enter')
      await expect(d.locator('.object-hit b')).toHaveText('Inventory')
      await expect(d.locator('.object-hit small')).toHaveText('catalog / ' + peer)
      assert.equal(calls.filter((m) => m === 'searchObjects').length, searches + 1)
      await key('Escape')
      await expect(scope).toHaveText(editorTarget, { useInnerText: true })
      const reads = calls.filter((m) => m === 'pgBrowse').length
      const loads = calls.filter((m) => m === 'catalog').length
      await branch.locator('.tree-object .tree-title').first().focus()
      await key('F5')
      await expect.poll(() => calls.filter((m) => m === 'pgBrowse').length).toBe(reads + 1)
      await expect(expand).toHaveAttribute('aria-busy', 'false')
      assert.equal(calls.filter((m) => m === 'catalog').length, loads)
      await expand.focus()
      await key('ControlOrMeta+Shift+Enter')
      await key('ControlOrMeta+Enter')
      await expect(scope).toContainText('catalog / ' + peer)
      await expect(src).toHaveCount(1)
      await typeSql('SELECT 1')
      await page
        .locator('.cm-content')
        .dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, repeat: true })
      const notice = page.locator('.schema-notice')
      if (mssql) {
        await expect(notice).toContainText('Home')
        await expect(notice).toContainText('[' + peer + '].')
      } else await expect(notice).toHaveCount(0)
      await scope.click()
      if (mssql) {
        await expect(d.getByLabel('目标数据库')).toBeEnabled()
        await expect(d.getByLabel('目标数据库').locator('option')).toHaveCount(extra.length + 2)
      } else {
        await expect(d.getByLabel('目标数据库')).toBeDisabled()
        await expect(d.getByText('手动输入库名')).toHaveCount(0)
      }
      await expect(d.getByLabel('目标架构')).toHaveValue(peer)
      await snap('qa-' + root.engine + '-scope')
      await key('Escape')
      await typeSql(mssql ? 'SELECT a.id FROM Accounts AS a' : 'SELECT a."id" FROM "Home"."Accounts" a')
      await key('End')
      await key('F12')
      await expect(page.locator('.table-pane .source-schema')).toContainText('catalog / Home')
      await expect(page.locator('.meta-table')).toContainText('id')
      if (mssql) {
        stage('SQL Server · 127 个库时保留默认库和当前库，未展开库不读表')
        await scope.click()
        await d.getByLabel('目标数据库').selectOption('reports')
        await expect(d.getByLabel('目标架构')).toBeEnabled()
        await d.getByLabel('目标架构').selectOption('Home')
        await d.getByRole('button', { name: '新建查询' }).click()
        await expect(scope).toContainText('reports / Home')
        await expect(current.locator('.pg-database .pg-expand')).toHaveCount(102)
        await expect(current.getByRole('button', { name: 'catalog', exact: true })).toBeVisible()
        await expect(current.locator('.pg-database.pg-active .pg-expand')).toHaveText('reports')
        await current.locator('.load-more').last().click()
        await expect(current.locator('.pg-database .pg-expand')).toHaveCount(127)
        await expect(current.locator('.pg-database.pg-active .pg-expand')).toHaveCount(1)
      }
    }
    assert.ok(calls.includes('pgBrowse'))
    assert.ok(!calls.includes('execute'))
    assert.deepEqual(rejected, [])
  } finally {
    await page.unroute('**/api', directory)
  }
}
