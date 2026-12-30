import test from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { Service } from '../../src/server/service'
import { spawnNode } from '../../src/server/bridge'
import { clientName, validateClient } from '../../src/server/data/nativeDump'
import { dumpIssue, dumps, hasNativeDump } from '../../src/shared/data/backup'
import {
  blankProfile,
  type Credentials,
  type Profile,
  type Method,
  type Params,
  type Output,
} from '../../src/shared/model'

test('Native backups are desktop-only, refuse other tools, tunnel bypass and ambiguous endpoints', async (t) => {
  const p = { ...blankProfile('postgres'), database: 'demo' }
  const root = mkdtempSync(join(tmpdir(), 'dbsail-check-tool-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const database of ['--file=other', 'host=other', 'postgresql://elsewhere/example', 'db\nname'])
    assert.ok(dumpIssue({ ...p, database }))
  assert.ok(dumpIssue({ ...p, host: 'a,b' }))
  assert.ok(
    dumpIssue({ ...p, ssh: { host: 'host', port: 22, user: 'x', auth: 'agent', fingerprint: 'test' } }),
  )
  assert.equal(dumpIssue(p), undefined)
  await assert.rejects(validateClient('pg_dump', 'pg_dump.exe'), /请选择本机/)
  await assert.rejects(validateClient('pg_dump', process.execPath), /请选择本机/)
  await assert.rejects(validateClient('pg_dump', join(root, clientName('pg_dump'))), /本机文件/)
})

type Tools = Record<keyof typeof dumps, { dump: string; load: string }>
// Explicit opt-in only. Use two disposable, empty, loopback labs. Never
// restore a file supplied from outside this test.
const read = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'))
if (process.env.DBSAIL_DUMP_TOOLS && process.env.DBSAIL_TEST_CONFIG && process.env.DBSAIL_RESTORE_CONFIG) {
  const tools = read<Tools>(process.env.DBSAIL_DUMP_TOOLS)
  const target = read<Credentials[]>(process.env.DBSAIL_RESTORE_CONFIG)
  for (const source of read<Credentials[]>(process.env.DBSAIL_TEST_CONFIG)) {
    const e = source.profile.engine
    if (!hasNativeDump(e)) continue
    test(
      e + ' logical backup round-trips a view, Unicode, bytes, NULL and exact decimals in a second lab',
      async (t) => {
        const dest = target.find((c) => c.profile.engine === e)!
        for (const { profile } of [source, dest]) {
          assert.equal(profile.host, '127.0.0.1')
          assert.equal(profile.database, 'sailtest')
          assert.equal(!!profile.ssh || profile.tls, false)
        }
        assert.notEqual(source.profile.port, dest.profile.port)
        const root = mkdtempSync(join(tmpdir(), 'dbsail-dump-'))
        const spec = dumps[e]
        const path = join(root, '备份 02.' + spec.ext)
        let choice = tools[e].dump,
          chosen = 0
        const opts = { root, user: 'qa', shared: join(root, 'team'), spawn: spawnNode }
        const svc = new Service({
          ...opts,
          mode: 'desktop',
          chooseDump: async (name) => {
            chosen++
            assert.equal(name, clientName(spec.tool))
            return choice
          },
          saveFile: async (name) => {
            assert.ok(name.endsWith('.' + spec.ext))
            return path
          },
        })
        const run = async <M extends Method>(method: M, payload: Params<M>): Promise<Output<M>> => {
          const reply = await svc.request(method, payload)
          assert.equal(reply.ok, true, reply.error)
          return reply.data as Output<M>
        }
        const sql = async (id: string, sql: string) => {
          const res = await run('execute', { id, sql, approved: true, maxRows: 20, history: false })
          for (const r of res.results) assert.ifError(r.error)
          return res.results.at(-1)!.rows
        }
        t.after(async () => {
          await svc.close()
          rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
        })
        const ids: string[] = []
        for (const input of [source, dest]) {
          const { id } = await run('save', input)
          const cat = await run('connect', { id })
          assert.equal(cat.tables.length, 0, 'The isolated dump labs must be empty')
          ids.push(id)
        }
        const [a, b] = ids
        const table = 'dump_items_' + randomBytes(6).toString('hex')
        const view = table + '_view'
        const pg = e === 'postgres'
        try {
          await sql(
            a,
            `CREATE TABLE ${table} (id INTEGER PRIMARY KEY, label VARCHAR(90), amount DECIMAL(38,12), bin ${pg ? 'bytea' : 'BLOB'});
       INSERT INTO ${table} VALUES(1,'库帆 🚢 恢复',987654321123456789000.012345678901,${pg ? "decode('00f123ff','hex')" : "UNHEX('00f123ff')"}),(2,NULL,NULL,NULL);
       CREATE VIEW ${view} AS SELECT id,label,amount,bin FROM ${table}`,
          )
          await run('transaction', { id: a, action: 'begin' })
          assert.match((await svc.request('backup', { id: a })).error!, /事务/)
          assert.equal(chosen, 0)
          await run('transaction', { id: a, action: 'rollback' })
          choice = process.execPath
          assert.match((await svc.request('backup', { id: a, program: tools[e].dump })).error!, /请选择本机/)
          assert.equal(existsSync(path), false)
          choice = tools[e].dump
          const cancel = svc.request('backup', { id: a })
          const task = await run('progress', { id: a })
          assert.equal(task?.kind, 'dump')
          await run('cancel', { id: a, taskId: task!.taskId })
          assert.match((await cancel).error!, /取消/)
          assert.equal(existsSync(path), false)
          if (pg) {
            const { id: other } = await run('save', source)
            await run('connect', { id: other })
            await run('transaction', { id: other, action: 'begin' })
            try {
              await sql(other, 'LOCK TABLE ' + table + ' IN ACCESS EXCLUSIVE MODE')
              const active = svc.request('backup', { id: a })
              for (let i = 0; i < 300; i++) {
                const state = await run('progress', { id: a })
                if (state?.phase === 'writing') break
                await pause(10)
              }
              await pause(180)
              const state = await run('progress', { id: a })
              assert.equal(state?.phase, 'writing')
              await run('cancel', { id: a, taskId: state!.taskId })
              assert.match((await active).error!, /取消/)
              assert.equal(existsSync(path), false)
              assert.equal(
                readdirSync(root).some((n) => n.startsWith('.dbsail-')),
                false,
              )
            } finally {
              await run('transaction', { id: other, action: 'rollback' })
              await run('disconnect', { id: other })
            }
          }
          const file = await run('backup', { id: a })
          assert.ok(file && file.bytes > 500 && !file.token)
          const dump = readFileSync(path)
          assert.equal(dump.length, file.bytes)
          if (source.password) assert.equal(dump.includes(source.password), false)
          assert.match((await svc.request('backup', { id: a })).error!, /同名/)
          assert.ok(dump.equals(readFileSync(path)))
          assert.equal(
            readdirSync(root).some((n) => n.startsWith('.dbsail-')),
            false,
          )
          const p = dest.profile
          const env = {
            ...process.env,
            PGPASSWORD: dest.password,
            PGSSLMODE: 'disable',
            MYSQL_PWD: dest.password,
          }
          const endpoint = ['--host=' + p.host, '--port=' + p.port]
          const args = pg
            ? [
                ...endpoint,
                '--no-password',
                '--no-owner',
                '--no-privileges',
                '--exit-on-error',
                '--username=' + p.user,
                '--dbname=' + p.database,
                path,
              ]
            : [
                '--no-defaults',
                ...(e === 'mysql' ? ['--no-login-paths', '--ssl-mode=DISABLED'] : ['--skip-ssl']),
                '--protocol=TCP',
                ...endpoint,
                '--user=' + p.user,
                '--default-character-set=utf8mb4',
                '--binary-mode',
              ]
          if (e === 'mysql' && p.serverKey) {
            const keyPath = join(root, 'public.pem')
            writeFileSync(keyPath, p.serverKey)
            args.push('--server-public-key-path=' + keyPath)
          }
          if (!pg) args.push(p.database)
          const load = spawnSync(tools[e].load, args, {
            env,
            windowsHide: true,
            input: pg ? undefined : dump,
            timeout: 30000,
          })
          assert.equal(
            load.status,
            0,
            load.stderr
              ?.toString()
              .replaceAll(dest.password || '***', '***')
              .slice(0, 350),
          )
          const check = `SELECT id,label,amount,${pg ? "UPPER(encode(bin,'hex'))" : 'HEX(bin)'} FROM ${view} ORDER BY id`
          const wanted = [
            [1, '库帆 🚢 恢复', '987654321123456789000.012345678901', '00F123FF'],
            [2, null, null, null],
          ]
          assert.deepEqual(await sql(a, check), wanted)
          assert.deepEqual(await sql(b, check), wanted)
          const web = new Service({ ...opts, mode: 'local', root: join(root, 'web') })
          try {
            const c = await web.request('save', source)
            const id = (c.data as Profile).id
            assert.ok((await web.request('connect', { id })).ok)
            assert.match((await web.request('backup', { id })).error!, /桌面版/)
          } finally {
            await web.close()
          }
        } finally {
          for (const id of ids) await sql(id, `DROP VIEW IF EXISTS ${view};DROP TABLE IF EXISTS ${table}`)
        }
      },
    )
  }
}
