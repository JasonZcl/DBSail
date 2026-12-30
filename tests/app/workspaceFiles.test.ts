import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../src/server/store'
import { Service } from '../../src/server/service'
import { spawnNode } from '../../src/server/bridge'
import { DEMO_ID } from '../../src/shared/model'

test('malformed workspace lists are preserved even on implicit history writes, save or clear', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-files-'))
  const shared = join(root, 'shared')
  const svc = new Service({ mode: 'desktop', root, shared, user: 'unit', spawn: spawnNode })
  t.after(async () => {
    await svc.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const store = new Store(root, shared, 'unit')
  const h = join(root, 'history.json')
  const s = join(root, 'scripts.json')
  const tpl = join(root, 'templates.json')
  const connections = join(root, 'connections.json')
  for (const raw of ['{bad file', '{}', '[null]', '[{"some":"data"}]']) {
    for (const f of [h, s, tpl, connections]) writeFileSync(f, raw)
    for (const m of ['history', 'library', 'templates', 'init', 'clearHistory'] as const) {
      const result = await svc.request(m)
      assert.equal(result.ok, false, m)
      assert.equal(result.code, 'WORKSPACE_FILE')
      assert.doesNotMatch(result.error!, /some|bad file|unit|dbsail-files-/)
    }
    assert.throws(() => store.removeHistory([]), /history.json/)
    assert.throws(() => store.saveScript({ name: 'draft', sql: 'SELECT 1', shared: false }), /scripts.json/)
    assert.throws(
      () => store.saveTemplate({ name: 'query', trigger: 'sel', sql: 'select 1' }),
      /templates.json/,
    )
    for (const f of [h, s, tpl, connections]) assert.equal(readFileSync(f, 'utf8'), raw)
  }
  writeFileSync(connections, '[]')
  const init = await svc.request('init')
  assert.ok(init.ok, init.error)
  assert.ok((await svc.request('connect', { id: DEMO_ID })).ok)
  const sql = "INSERT INTO categories(name) VALUES ('store-recovery')"
  const reply = await svc.request('execute', { id: DEMO_ID, sql, maxRows: 5 })
  assert.ok(reply.ok, reply.error)
  assert.equal(readFileSync(h, 'utf8'), '[{"some":"data"}]')
  writeFileSync(h, '[]')
  const count = await svc.request('execute', {
    id: DEMO_ID,
    sql: "SELECT COUNT(*) FROM categories WHERE name='store-recovery'",
    maxRows: 2,
  })
  assert.equal((count.data as import('../../src/shared/model').QueryReply).results[0].rows[0][0], 1)
  assert.equal(store.history().length, 1)
  writeFileSync(s, '[]')
  writeFileSync(join(shared, 'scripts.json'), 'malformed')
  assert.throws(() => store.library(), /shared\/scripts.json/)
  writeFileSync(join(shared, 'scripts.json'), '[]')
  assert.deepEqual(store.library(), [])
})
