import { external, enterprise } from '../fixtures/instances'
import test from 'node:test'
import { strict as assert } from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { previewFile, importBatches } from '../../src/shared/data/streamFile'
import { createReadStream, mkdtempSync, rmSync, openAsBlob } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { Service } from '../../src/server/service'
import { spawnNode } from '../../src/server/bridge'
import {
  blankProfile,
  DEMO_ID,
  MAX_TRANSFER,
  type CopyColumn,
  type Params,
  type Output,
  type Method,
} from '../../src/shared/model'
import { quote, tableName, limitSelect } from '../../src/shared/sql/statements'

// Opt-in release test. Use only disposable database accounts supplied for this purpose.
if (process.env.DBSAIL_SCALE === '1')
  test('Release scale verification with 1,000,000 SQLite rows and 120,003 per writable destination', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'dbsail-scale-'))
    const svc = new Service({
      mode: 'local',
      user: 'scale',
      root,
      shared: join(root, 'team'),
      spawn: spawnNode,
    })
    const run = async <M extends Method>(method: M, args: Params<M>): Promise<Output<M>> => {
      const res = await svc.request(method, args)
      assert.ok(res.ok, res.error)
      return res.data as Output<M>
    }
    const table = 'sail_scale_' + randomBytes(9).toString('hex')
    const paths = ['id', 'account', 'note', 'amount']
    const mapping = paths.map((field) => ({ from: field, to: field }))
    const fields: CopyColumn[] = paths.map((name, i) => ({
      name,
      primary: i === 0,
      required: i !== 2,
      type: i ? 'TEXT' : 'BIGINT',
    }))
    const measure = async <T>(label: string, action: () => Promise<T>) => {
      const start = performance.now()
      const result = await action()
      t.diagnostic(label + ' · ' + Math.round(performance.now() - start) + ' ms')
      return result
    }
    const cleanup: { id: string; sql: string }[] = []
    const source = DEMO_ID
    const count = 1000000
    const segment = 120003
    const sql = async (id: string, sql: string) => {
      const reply = await run('execute', {
        id,
        sql,
        approved: true,
        maxRows: 10,
        history: false,
        timeout: 240,
      })
      for (const r of reply.results) assert.ifError(r.error)
      return reply.results[0].rows
    }
    try {
      const target = (
        await run('save', { profile: { ...blankProfile('sqlite'), file: 'scale.db' }, create: true })
      ).id
      for (const id of [source, target]) await run('connect', { id })
      await measure('SQLite generate', () =>
        sql(
          source,
          `CREATE TABLE ${table} (id INTEGER PRIMARY KEY,account TEXT NOT NULL,note TEXT,amount TEXT NOT NULL);
  WITH RECURSIVE seq(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM seq WHERE x<${count})
  INSERT INTO ${table} SELECT x,printf('%013d',x),CASE WHEN x%13=0 THEN NULL ELSE '库帆，订单 🚢 '||x END,CAST(9007199254740993000+x AS TEXT)||'.0001' FROM seq`,
        ),
      )
      await run('catalog', { id: source })
      const args = {
        source,
        table,
        target,
        destination: table,
        mapping,
        limit: MAX_TRANSFER,
        expected: count,
        create: fields.map((c, i) => (i ? c : { ...c, type: 'INTEGER' })),
      }
      const write = await measure('SQLite → SQLite 1M', () => run('transfer', args))
      assert.equal(write, count)
      await run('catalog', { id: target })
      const verify = await measure('Compare 1M', () => run('compareRows', args))
      assert.equal(verify.count.same, count)
      assert.equal(verify.changes.length, 0)
      const file = await measure('Export 1M JSON', () =>
        run('exportTable', {
          id: target,
          name: 'scale',
          safe: true,
          format: 'json',
          columns: paths,
          source: { table, size: 50, offset: 0, search: '', filters: [] },
          expected: count,
        }),
      )
      assert.ok(file?.token)
      const path = svc.takeDownload(file.token)!
      try {
        let n = 0
        for await (const line of createInterface({
          input: createReadStream(path.path),
          crlfDelay: Infinity,
        })) {
          if (line === '[' || line === ']') continue
          n++
          if (n === 1 || n % 10000 === 0 || n === count) {
            const data = JSON.parse(line.replace(/,$/, ''))
            assert.equal(data.id, n)
            assert.equal(data.account, String(n).padStart(13, '0'))
            assert.equal(data.amount, (9007199254740993000n + BigInt(n)).toString() + '.0001')
            assert.equal(data.note, n % 13 ? '库帆，订单 🚢 ' + n : null)
          }
        }
        assert.equal(n, count)
        t.diagnostic('JSON bytes ' + path.bytes)
      } finally {
        await path.dispose()
      }
      const lineFile = await measure('Export 1M JSONL', () =>
        run('exportTable', {
          id: target,
          name: 'scale',
          format: 'jsonl',
          expected: count,
          safe: true,
          columns: paths,
          source: { table, size: 50, offset: 0, search: '', filters: [] },
        }),
      )
      assert.ok(lineFile?.token)
      const local = svc.takeDownload(lineFile.token)!
      const loaded = table + '_jsonl'
      try {
        const blob = await openAsBlob(local.path)
        t.diagnostic('JSONL bytes ' + blob.size)
        const preview = await measure('Preview 1M JSONL', () => previewFile(blob, 'jsonl'))
        assert.equal(preview.count, count)
        assert.deepEqual(preview.columns, paths)
        await measure('Import 1M JSONL', async () => {
          const { token } = await run('beginImport', {
            id: target,
            table: loaded,
            columns: paths,
            expected: count,
            create: args.create,
          })
          let offset = 0
          try {
            for await (const rows of importBatches(blob, preview, [0, 1, 2, 3], false)) {
              const done = await run('importBatch', { id: target, token, offset, rows })
              assert.equal(done, offset + rows.length)
              offset = done
            }
            assert.equal(await run('finishImport', { id: target, token, offset }), count)
          } catch (error) {
            await run('abortImport', { id: target, token }).catch(() => {})
            throw error
          }
        })
        await run('catalog', { id: target })
        const values = await measure('Compare JSONL round trip 1M', () =>
          run('compareRows', { ...args, destination: loaded }),
        )
        assert.equal(values.count.same, count)
        assert.equal(values.changes.length, 0)
      } finally {
        await local.dispose()
      }
      await sql(target, 'DROP TABLE ' + loaded)
      const backup = await measure('Online backup 1M', () => run('backup', { id: target }))
      const copy = svc.takeDownload(backup!.token!)!
      const db = new DatabaseSync(copy.path, { readOnly: true })
      try {
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get()?.n, count)
        assert.equal(db.prepare('PRAGMA quick_check').get()?.quick_check, 'ok')
      } finally {
        db.close()
        await copy.dispose()
      }
      await sql(target, 'DELETE FROM ' + table + ' WHERE id>' + segment)
      let previous = target
      const duck = { profile: { ...blankProfile('duckdb'), file: 'scale.duckdb' }, create: true }
      for (const entry of [duck, ...external, ...enterprise]) {
        const { id, engine, schema } = await run('save', entry)
        await run('connect', { id })
        const q = tableName(engine, table, schema)
        const create = fields.map((field, i) => ({
          ...field,
          type:
            engine === 'oracle'
              ? i
                ? 'VARCHAR2(255 CHAR)'
                : 'NUMBER(19)'
              : engine === 'sqlserver' && i
                ? 'NVARCHAR(255)'
                : field.type,
        }))
        const real = { ...args, source: previous, target: id, create, expected: segment }
        assert.equal(
          await measure('Transfer ' + engine + ' ' + segment, () => run('transfer', real)),
          segment,
        )
        cleanup.push({ id, sql: 'DROP TABLE ' + q + (engine === 'oracle' ? ' PURGE' : '') })
        await run('catalog', { id })
        const match = await measure('Verify ' + engine, () => run('compareRows', real))
        assert.equal(match.count.same, segment)
        const tail = await sql(
          id,
          limitSelect(engine, 'SELECT * FROM ' + q + ' ORDER BY ' + quote(engine, 'id') + ' DESC', 1),
        )
        assert.deepEqual(tail[0].slice(1), [
          String(segment).padStart(13, '0'),
          segment % 13 ? '库帆，订单 🚢 ' + segment : null,
          (9007199254740993000n + BigInt(segment)).toString() + '.0001',
        ])
        previous = id
      }
    } finally {
      try {
        for (const { id, sql: drop } of cleanup) await sql(id, drop)
      } finally {
        await svc.close()
        rmSync(root, { force: true, recursive: true, maxRetries: 15, retryDelay: 160 })
      }
    }
  })
