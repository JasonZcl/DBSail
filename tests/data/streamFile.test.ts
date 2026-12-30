import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { previewFile, importBatches } from '../../src/shared/data/streamFile'
import { DEMO_ID, type Cell } from '../../src/shared/model'
import { workspace } from '../fixtures/liveWorkspace'
import { external } from '../fixtures/instances'
import { quote } from '../../src/shared/sql/statements'
import { BulkJobs } from '../../src/server/data/bulk'
import { ImportJobs } from '../../src/server/data/importJobs'
import type { Bridge } from '../../src/server/bridge'
import { setTimeout as delay } from 'node:timers/promises'

test('Streaming CSV and TSV preserve CRLF, quotes, delimiter, UTF-8 and blank cells across one-byte slices', async () => {
  const blob = new Blob(['\ufeffid;城市;备注\r\n1;上海;"line 1\r\nline ""2"""\r\n\r\n2;;末尾'])
  const options = { blockBytes: 1 }
  const preview = await previewFile(blob, 'csv', options)
  assert.equal(preview.count, 2)
  assert.deepEqual(preview.columns, ['id', '城市', '备注'])
  const result: Cell[][] = []
  for await (const rows of importBatches(blob, preview, [2, 1], true, options)) result.push(...rows)
  assert.deepEqual(result, [
    ['line 1\r\nline "2"', '上海'],
    ['末尾', null],
  ])
  const tsv = await previewFile(new Blob(['id\ttitle\n1\t"甲,乙"']), 'tsv', options)
  assert.deepEqual(tsv.rows, [['1', '甲,乙']])
  for (const raw of ['a,b\n1\n', 'a,a\n1,2', 'a,b\n1,"x', 'a,b\n1,"x"y', 'a,b\n'])
    await assert.rejects(previewFile(new Blob([raw]), 'csv', options))
  await assert.rejects(previewFile(new Blob([new Uint8Array([97, 10, 255])]), 'csv', options), /UTF-8/)
  const stop = new AbortController()
  await assert.rejects(
    previewFile(blob, 'csv', { ...options, signal: stop.signal, progress: () => stop.abort() }),
    { name: 'AbortError' },
  )
})
test('Streaming JSONL scans late keys, maintains precision and rejects row drift', async () => {
  const lines = [
    '{"name":"甲","n":1,"good":true}',
    '{"n":2,"name":"乙"}',
    '{"name":"三"}',
    '{"n":4}',
    '{"n":5}',
    '{"n":9223372036854775807,"obj":{"i":9007199254740993}}',
  ]
  const file = new Blob([lines.join('\r\n')])
  const view = await previewFile(file, 'jsonl', { blockBytes: 3 })
  assert.equal(view.count, 6)
  assert.deepEqual(view.columns, ['name', 'n', 'good', 'obj'])
  assert.equal(view.rows.length, 5)
  assert.equal(view.rows[0][3], null)
  assert.deepEqual(view.typeSample, ['', '', true, ''])
  const rows: Cell[][] = []
  for await (const batch of importBatches(file, view, [1, 3], false, { blockBytes: 5 })) rows.push(...batch)
  assert.deepEqual(rows.at(-1), ['9223372036854775807', '{"i":9007199254740993}'])
  for (const source of ['[]', 'null', '{"a":1},{"b":2}', '{"a":true}\n{bad}'])
    await assert.rejects(previewFile(new Blob([source]), 'jsonl'), /JSONL/)
  await assert.rejects(importBatches(new Blob([lines[0]]), view, [1], false).next(), /行数/)
  await assert.rejects(importBatches(new Blob(['{"other":1}']), view, [1], false).next(), /新增字段/)
})

test('A streamed CSV larger than 16 MiB and 20k rows is written in bounded batches and checked before commit', async (t) => {
  const { run, close } = workspace()
  t.after(close)
  const id = DEMO_ID
  await run('connect', { id })
  const total = 21007
  const block = 'x'.repeat(830)
  const file = new Blob(['id,note\n', ...Array.from({ length: total }, (_, i) => i + ',' + block + i + '\n')])
  assert.ok(file.size > 16 * 1024 * 1024)
  const preview = await previewFile(file, 'csv')
  assert.equal(preview.count, total)
  const args = {
    id,
    table: 'large_csv',
    columns: preview.columns,
    expected: total,
    create: [
      { name: 'id', type: 'INTEGER', primary: true, required: true },
      { name: 'note', type: 'TEXT', primary: false, required: false },
    ],
  }
  const { token } = await run('beginImport', args)
  await assert.rejects(run('catalog', { id }), /正在处理/)
  let offset = 0
  for await (const rows of importBatches(file, preview, [0, 1], false)) {
    assert.ok(rows.length <= 1000)
    const done = await run('importBatch', { id, token, offset, rows })
    assert.equal(done, offset + rows.length)
    offset = done
  }
  assert.equal(await run('finishImport', { id, token, offset }), total)
  const check = await run('execute', {
    id,
    sql: 'SELECT count(*),max(id),max(length(note)) FROM large_csv',
    maxRows: 1,
  })
  assert.deepEqual(check.results[0].rows, [[total, total - 1, 835]])
  assert.equal(await run('progress', { id }), null)
})

test('An abandoned upload rejects the pending worker pull and releases the connection', async () => {
  const bulk = new BulkJobs()
  const jobs = new ImportJobs(bulk, 30)
  const db = {
    busy: false,
    request: async (
      _m: string,
      _a: unknown,
      _c: unknown,
      _ms: number,
      h: { pull: (n: number) => Promise<unknown> },
    ) => h.pull(0),
  } as unknown as Bridge
  const id = 'test-upload'
  const { token } = await jobs.begin(db, { id, table: 'tmp', columns: ['k'], expected: 1 })
  assert.ok(bulk.busy(id))
  await delay(80)
  assert.equal(bulk.busy(id), false)
  assert.throws(() => jobs.send({ id, token, offset: 0, rows: [[1]] }), /过期/)
})
for (const input of [undefined, ...external]) {
  const engine = input?.profile.engine || 'sqlite'
  test(
    engine +
      ' · duplicate batch, wrong token, cancellation and late constraint failure leave no partial rows',
    async (t) => {
      const { run, close } = workspace()
      t.after(close)
      const id = input ? (await run('save', input)).id : DEMO_ID
      await run('connect', { id })
      const table = 'i_' + randomUUID().replaceAll('-', '').slice(0, 14),
        ref = quote(engine, table)
      const sql = async (text: string) => {
        const data = await run('execute', { id, sql: text, maxRows: 10, approved: true })
        if (data.results[0].error) throw new Error(data.results[0].error)
        return data.results[0].rows
      }
      await sql('CREATE TABLE ' + ref + ' (id INTEGER PRIMARY KEY, note VARCHAR(256))')
      try {
        await run('catalog', { id })
        const settings = { id, table, columns: ['id', 'note'], expected: 3 }
        for (const mode of ['stop', 'abort', 'conflict', 'success']) {
          const { token } = await run('beginImport', settings)
          await assert.rejects(
            run('importBatch', { id, token: randomUUID(), offset: 0, rows: [[0, 'bad']] }),
            /过期/,
          )
          const start = {
            id,
            token,
            offset: 0,
            rows: [
              [1, '甲'],
              [2, '乙'],
            ],
          }
          assert.equal(await run('importBatch', start), 2)
          await assert.rejects(run('importBatch', start), /乱序/)
          await assert.rejects(run('finishImport', { id, token, offset: 2 }), /行数/)
          if (mode === 'stop') await run('cancel', { id, taskId: (await run('progress', { id }))!.taskId })
          if (mode === 'abort') await run('abortImport', { id, token })
          if (mode === 'conflict')
            await assert.rejects(run('importBatch', { id, token, offset: 2, rows: [[2, '重复键']] }), /行/)
          if (mode === 'success') {
            assert.equal(
              await run('importBatch', { id, token, offset: 2, rows: [[3, 'DBSail_100% 上海']] }),
              3,
            )
            assert.equal(await run('finishImport', { id, token, offset: 3 }), 3)
            await assert.rejects(run('finishImport', { id, token, offset: 3 }), /过期/)
          }
          assert.equal(await run('progress', { id }), null)
          assert.equal(Number((await sql('SELECT COUNT(*) FROM ' + ref))[0][0]), mode === 'success' ? 3 : 0)
        }
        const found = await run('findValue', { id, table, text: '_100% 上海' })
        assert.equal(found.rows[0].column, 'note')
        assert.equal(found.rows[0].key, 'id=3')
        assert.equal((await run('findValue', { id, table, column: 'note', text: '%' })).rows.length, 1)
        assert.equal(
          (await run('findValue', { id, table, column: 'note', text: "' OR 1=1 --" })).rows.length,
          0,
        )
        await assert.rejects(run('findValue', { id, table, column: 'not_a_column', text: 'abc' }), /字段/)
      } finally {
        await sql('DROP TABLE ' + ref)
      }
    },
  )
}
