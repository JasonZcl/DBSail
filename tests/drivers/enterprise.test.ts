import { simulatedDirectory } from '../fixtures/enterpriseFixture'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { workspace } from '../fixtures/liveWorkspace'
import { Session } from '../../src/server/session'
import { col, obj } from '../../src/server/drivers/base'
import { blankProfile, DEMO_ID, type ExecArgs } from '../../src/shared/model'
import {
  bindStatement,
  changeSql,
  isBinary,
  limitSelect,
  literal,
  pageSql,
  quote,
  splitSql,
  tableName,
} from '../../src/shared/sql/statements'
import { createSql, alterSql, newColumn } from '../../src/shared/catalog/design'
import { copyColumns, copySql, fileColumns } from '../../src/shared/data/copy'
import { differences } from '../../src/shared/catalog/compare'
import { relations, relationQuery } from '../../src/shared/sql/joins'
import { blankSelection, queryText, relatedTables } from '../../src/shared/sql/select'
import { explainPlan, visibleSteps } from '../../src/shared/sql/plan'
import { enterprise } from '../fixtures/instances'

test('SQL Server and Oracle use independent dialects for quotes, batches, literals and repeated binds', () => {
  assert.equal(blankProfile('sqlserver').port, 1433)
  assert.equal(blankProfile('sqlserver').tls, true)
  assert.equal(blankProfile('oracle').port, 1521)
  assert.equal(blankProfile('oracle').database, 'FREEPDB1')
  const ms = splitSql(
    "SELECT N'GO;:text' AS [a]]:b;], :p, :p /* a /* b */ c; */\r\n  GO -- separate\r\n SELECT :k;",
    'sqlserver',
  )
  assert.equal(ms.length, 2)
  const bind = bindStatement('sqlserver', ms[0], [{ name: 'p', value: '资料' }])
  assert.deepEqual(bind.values, ['资料'])
  assert.ok(bind.sql.includes('@dbsail_1, @dbsail_1'))
  assert.equal(quote('sqlserver', 'a]b'), '[a]]b]')
  assert.equal(literal('sqlserver', "O'海"), "N'O''海'")
  assert.equal(limitSelect('sqlserver', 'SELECT DISTINCT * FROM t', 8), 'SELECT DISTINCT TOP (8) * FROM t')
  assert.equal(limitSelect('oracle', 'SELECT * FROM t', 12), 'SELECT * FROM t FETCH FIRST 12 ROWS ONLY')
  const ora = splitSql(
    "SELECT q'[one';:bad]' a, nq'<two';:bad>' b, :p+:p FROM dual; SELECT q'!;!' FROM dual",
    'oracle',
  )
  assert.equal(ora.length, 2)
  const bound = bindStatement('oracle', ora[0], [{ name: 'p', value: 5 }])
  assert.deepEqual(bound.values, [5, 5])
  assert.ok(bound.sql.includes(':1+:2'))
  assert.throws(() => quote('oracle', 'broken"name'), /双引号/)
  assert.throws(() => quote('oracle', '库'.repeat(43)), /128/)
  assert.throws(() => quote('sqlserver', 'a'.repeat(129)), /128/)
  for (const e of ['sqlserver', 'oracle'] as const) {
    const t = obj('T', 'table')
    t.schema = 'east]zone'
    t.columns = [
      col('k', e === 'oracle' ? 'NUMBER(19)' : 'INT', { pk: true }),
      col('v', e === 'oracle' ? 'TIMESTAMP(9)' : 'DECIMAL(38,12)'),
    ]
    const page = pageSql(e, t, { table: 'T', size: 2, offset: 1, search: 'A!%_[', filters: [] })
    assert.ok(page.sql.includes('OFFSET 1 ROWS FETCH NEXT 2 ROWS ONLY'))
    assert.equal(page.params[0], e === 'oracle' ? '%A!!!%!_[%' : '%A!!!%!_![%')
    assert.ok(page.sql.includes(e === 'oracle' ? 'TO_CHAR("v"' : 'CONVERT(varchar(64), [v]'))
    assert.ok(page.all(['v'], true).startsWith('SELECT ' + quote(e, 'v') + ' FROM '))
    if (e === 'sqlserver') {
      assert.match(page.sql, /FROM \[east\]\]zone\]\.\[T\]/)
      t.columns[0].auto = true
      assert.throws(() => changeSql(e, t, { action: 'insert', values: { k: 2 } }), /标识列/)
    } else assert.throws(() => changeSql(e, t, { action: 'insert', values: { v: '' } }), /空字符串/)
  }
})

test('Schema comparison, type mapping and DDL previews respect the target dialect', () => {
  const c = col('id', 'BIGINT', { pk: true, nullable: false })
  const fields = [
    c,
    col('text', 'TEXT'),
    col('money', 'DECIMAL(38,10)'),
    col('flag', 'BOOLEAN'),
    col('d', 'TIMESTAMP(9)'),
  ]
  assert.deepEqual(
    copyColumns('oracle', fields, 'postgres').map((f) => f.type),
    ['NUMBER(19)', 'CLOB', 'DECIMAL(38,10)', 'NUMBER(1)', 'TIMESTAMP(9)'],
  )
  assert.deepEqual(
    copyColumns('sqlserver', fields, 'oracle').map((f) => f.type),
    ['BIGINT', 'NVARCHAR(MAX)', 'DECIMAL(38,10)', 'BIT', 'NVARCHAR(MAX)'],
  )
  assert.equal(fileColumns('oracle', ['id'], [[42]])[0].type, 'NUMBER(19)')
  assert.equal(fileColumns('sqlserver', ['code'], [['0012']])[0].type, 'NVARCHAR(MAX)')
  assert.throws(
    () => copySql('sqlserver', 't', [{ name: 'k', type: 'NVARCHAR(MAX)', primary: true, required: true }]),
    /主键/,
  )
  const t = obj('one', 'table')
  t.columns = fields
  const left = { schema: 'src', tables: [t], version: '', database: '' }
  const right = { schema: "D'B", tables: [], version: '', database: '' }
  assert.ok(differences(left, right, 'sqlserver', 'postgres')[0].sql?.includes("[D'B].[one]"))
  const rename = alterSql('sqlserver', 'one', 'rename', newColumn('sqlserver'), ['id'], "a'b", false, "D'B")
  assert.ok(rename.includes("N'[D''B].[one].[id]', N'a''b'"))
  const identity = createSql('oracle', 'T', [
    newColumn('oracle', true),
    { ...newColumn('oracle'), name: 'k', required: true, value: 'a' },
  ])
  assert.ok(identity.includes("DEFAULT 'a' NOT NULL"))
  assert.equal(isBinary('BINARY_DOUBLE'), false)
  assert.equal(isBinary('RAW(16)'), true)
  assert.equal(isBinary('ROWVERSION'), true)
})

test('Server login fields cannot change an Oracle descriptor or silently carry credentials to a different service', async (t) => {
  const { run, close } = workspace()
  t.after(close)
  const profile = { ...blankProfile('oracle'), user: 'test_user' }
  const saved = await run('save', { profile, password: 'temporary-test' })
  assert.equal(saved.schema, 'TEST_USER')
  assert.equal(saved.hasPassword, true)
  const other = await run('save', { profile: { ...saved, database: 'OTHER' } })
  assert.equal(other.hasPassword, false)
  for (const database of [
    'pdb?wallet_location=somewhere',
    'a)(PORT=1)',
    'host:1521/S',
    'https://example.invalid/path',
  ])
    await assert.rejects(run('save', { profile: { ...profile, database } }), /服务名/)
  await assert.rejects(run('save', { profile: { ...profile, host: 'host)(PORT=9' } }), /主机名/)
  await assert.rejects(run('save', { profile: { ...blankProfile('sqlserver'), user: 'sail' } }), /数据库/)
})

test('SQL session guards reject transaction changes, unsupported blocks and dangerous second statements before dispatch', async () => {
  for (const e of ['oracle', 'sqlserver'] as const) {
    const db = new Session(blankProfile(e))
    const deny = async (sql: string) =>
      assert.rejects(db.execute({ sql, maxRows: 2, approved: true }), /架构|事务|分隔|PL\/SQL|工具栏/)
    await deny('COMMIT')
    if (e === 'oracle') {
      await deny('ALTER SESSION SET CURRENT_SCHEMA=another')
      await deny('SELECT 1 FROM dual; DECLARE x NUMBER; BEGIN x:=1; END;')
    } else {
      await deny('SET SHOWPLAN_ALL ON')
      await deny('SELECT 1\nDELETE FROM t')
      await deny('SELECT 1\nUSE other')
    }
    await assert.rejects(db.execute({ sql: 'DELETE FROM t', maxRows: 1, explain: true }), /SELECT/)
    const readonly = new Session({ ...blankProfile(e), readOnly: true })
    await assert.rejects(
      readonly.execute({ sql: 'SELECT * INTO x FROM t', maxRows: 1, approved: true }),
      /只读/,
    )
    await assert.rejects(readonly.transaction('begin'), /只读/)
  }
})

// Opt-in tests run only against writable disposable accounts in DBSAIL_TEST_CONFIG.
for (const input of enterprise)
  test(
    input.profile.engine + ' · real catalogue, generated SQL, stale writes, plans, staging and transfers',
    async (t) => {
      const { svc, run, close } = workspace()
      const p = await run('save', input)
      const { engine: e, id, schema } = p
      const oracle = e === 'oracle'
      const q = (s: string) => quote(e, s)
      const name = (s: string) => tableName(e, s, schema)
      const seed = randomBytes(7).toString('hex')
      const parent = 'p_' + seed,
        child = 'c_' + seed,
        view = 'v_' + seed,
        copied = 'clone_' + seed,
        bulk = 'bulk_' + seed,
        failed = 'failed_' + seed
      const page = (table: string) => ({ id, table, size: 20, offset: 0, search: '', filters: [] })
      const exec = async (sql: string, args: Partial<ExecArgs> = {}) => {
        const r = await run('execute', { id, sql, maxRows: 20, approved: true, history: false, ...args })
        for (const item of r.results) assert.ifError(item.error)
        return r.results.at(-1)!
      }
      const tx = (action: 'begin' | 'rollback' | 'commit') => run('transaction', { id, action })
      const drop = (table: string) => 'DROP TABLE ' + name(table) + (oracle ? ' PURGE' : '')
      t.after(async () => {
        try {
          await svc.request('transaction', { id, action: 'rollback' })
          const cat = await run('catalog', { id })
          for (const n of [view, child, copied, bulk, failed, parent]) {
            if (cat.tables.some((t) => t.name === n))
              await exec(n === view ? 'DROP VIEW ' + name(n) : drop(n))
          }
        } finally {
          await close()
        }
      })
      const probe = await run('test', input)
      assert.ok(probe.schemas.includes(schema))
      assert.ok(probe.databases.includes(p.database))
      const before = await run('connect', { id })
      assert.equal(before.schema, schema)
      const initial = new Set(before.tables.map((t) => t.name))
      const idType = oracle ? 'NUMBER(19)' : 'INT'
      const draft = (field: string, type: string) => ({ ...newColumn(e), name: field, type })
      const key = { ...draft('id', idType), primary: true, required: true }
      const decimal = oracle ? 'NUMBER(38,12)' : 'DECIMAL(38,12)'
      const words = oracle ? 'VARCHAR2(255 CHAR)' : 'NVARCHAR(255)'
      const date = oracle ? 'TIMESTAMP(9)' : 'DATETIME2(7)'
      const text = oracle ? 'CLOB' : 'NVARCHAR(MAX)'
      await exec(
        createSql(
          e,
          parent,
          [
            key,
            { ...draft('label', words), required: true },
            draft('amount', decimal),
            draft('stamp', date),
            draft('note', text),
          ],
          schema,
        ),
      )
      await exec(
        createSql(
          e,
          child,
          [
            { ...newColumn(e, true), name: 'id' },
            { ...draft('pid', idType), ref: parent, target: 'id' },
          ],
          schema,
        ),
      )
      await exec(alterSql(e, parent, 'add', draft('tag', words), [], '', false, schema))
      await exec(alterSql(e, parent, 'index', newColumn(e), ['label'], 'idx_' + seed, false, schema))
      await exec('CREATE VIEW ' + name(view) + ' AS SELECT ' + q('id') + ' FROM ' + name(parent))
      const cat = await run('catalog', { id })
      const table = cat.tables.find((t) => t.name === parent)!
      const dependent = cat.tables.find((t) => t.name === child)!
      assert.ok(table.columns[0].pk)
      assert.equal(table.columns[2].type, decimal)
      assert.ok(table.indexes.some((index) => index.name === 'idx_' + seed))
      assert.equal(dependent.columns[0].auto, true)
      assert.equal(cat.tables.find((t) => t.name === view)?.kind, 'view')
      assert.match(await run('ddl', { id, table: child }), /FOREIGN KEY/i)
      assert.match(await run('ddl', { id, table: view }), /CREATE VIEW/i)
      const fields = table.columns.map((c) => c.name)
      const amount = '12345678901234567890123456.123456789012'
      const stamp = oracle ? '2026-12-19 12:34:56.123456789' : '2026-12-19T12:34:56.1234567'
      const data = { id, table: parent, columns: fields }
      assert.equal(
        await run('import', {
          ...data,
          rows: [
            [1, 'Alpha', amount, stamp, '备注 🚢', 'x'],
            [2, 'A!%_[中文', '10', null, null, null],
            [3, "O'Neil", 2, null, '文本', null],
          ],
        }),
        3,
      )
      assert.equal(
        await run('apply', { id, table: child, changes: [{ action: 'insert', values: { pid: 1 } }] }),
        1,
      )
      const find = page(parent)
      const original = (await run('browse', find)).rows[0]
      assert.equal(original[2], amount)
      assert.equal(original[3], stamp)
      assert.equal((await run('browse', { ...find, search: '!%_[' })).count, 1)
      assert.equal(
        (await run('browse', { ...find, filters: [{ column: 'label', op: 'contains', value: 'alpha' }] }))
          .count,
        1,
      )
      assert.equal(
        Number(
          (await run('browse', { ...find, sort: { column: 'amount', desc: false }, size: 1, offset: 1 }))
            .rows[0][0],
        ),
        2,
      )
      const rel = relations([table, dependent])[0]
      assert.equal((await exec(relationQuery(e, rel, schema))).rows.length, 1)
      const spec = blankSelection(parent)
      spec.joins = relatedTables([table, dependent], [parent])
      spec.selection = [
        { at: 0, column: 'label', fn: '', order: 'ASC' },
        { at: 1, column: 'id', fn: 'COUNT', order: '' },
      ]
      spec.filters = [{ at: 0, column: 'id', op: 'eq', value: ':key' }]
      const params = [{ name: 'key', value: 1 }]
      const aggregate = await exec(queryText(e, cat.tables, spec), { parameters: params })
      assert.equal(aggregate.rows[0][0], 'Alpha')
      assert.equal(Number(aggregate.rows[0][1]), 1)
      const search =
        'SELECT ' +
        q('label') +
        ' FROM ' +
        name(parent) +
        ' WHERE ' +
        q('id') +
        '=:key OR ' +
        q('id') +
        '=:key'
      assert.deepEqual((await exec(search, { parameters: params })).rows, [['Alpha']])
      const edits = { id, table: parent }
      const update = (value: string) =>
        run('apply', { ...edits, changes: [{ action: 'update', original, values: { label: value } }] })
      await tx('begin')
      assert.equal(await update('alpha'), 1)
      const plan = explainPlan(e, await exec(search, { parameters: params, explain: true }))
      assert.ok(plan.steps.length >= 2)
      assert.ok(plan.steps.some((s) => s.depth === 1))
      assert.equal(visibleSteps(plan.steps, new Set([plan.steps[0].id])).length, 1)
      assert.deepEqual((await exec(search, { parameters: params })).rows, [['alpha']])
      await assert.rejects(update('stale'), /可能已被修改/)
      await assert.rejects(
        run('import', {
          ...data,
          rows: [
            [4, 'rollback', 1, null, null, null],
            [1, 'duplicate', 3, null, null, null],
          ],
        }),
      )
      assert.equal((await run('browse', find)).count, 3)
      assert.deepEqual((await exec(search, { parameters: params })).rows, [['alpha']])
      if (oracle) {
        await assert.rejects(exec('DROP TABLE ' + name(child)), /隐式提交/)
        await assert.rejects(
          run('import', {
            ...data,
            table: failed,
            create: copyColumns(e, table.columns, e),
            rows: [[5, 'x', null, null, null, null]],
          }),
          /隐式提交/,
        )
      }
      await tx('rollback')
      assert.deepEqual((await exec(search, { parameters: params })).rows, [['Alpha']])
      await tx('begin')
      await update('committed')
      await tx('commit')
      assert.deepEqual((await exec(search, { parameters: params })).rows, [['committed']])
      await tx('begin')
      const broken = await run('execute', {
        id,
        sql: 'SELECT * FROM ' + name('missing_' + seed),
        maxRows: 1,
        history: false,
      })
      assert.ok(broken.results[0].error)
      await assert.rejects(tx('commit'), /回滚/)
      await tx('rollback')
      const clone = {
        source: id,
        target: id,
        table: parent,
        destination: copied,
        mapping: fields.map((f) => ({ from: f, to: f })),
        create: copyColumns(e, table.columns, e),
        expected: 3,
        limit: 10,
      }
      await assert.rejects(run('transfer', { ...clone, destination: failed, limit: 1 }), /上限|预览/)
      assert.equal(await run('transfer', clone), 3)
      await run('catalog', { id })
      assert.deepEqual((await run('browse', page(copied))).rows, (await run('browse', find)).rows)
      const file = await run('exportTable', {
        id,
        source: find,
        columns: fields,
        expected: 3,
        name: parent,
        format: 'sql',
        safe: true,
      })
      const download = svc.takeDownload(file!.token!)!
      try {
        const sql = readFileSync(download.path, 'utf8')
        assert.ok(sql.includes('INSERT INTO ' + name(parent)))
        assert.ok(sql.includes(amount))
        assert.ok(sql.includes(stamp))
        assert.ok(sql.includes("O''Neil"))
      } finally {
        await download.dispose()
      }

      // Exercise byte limits, null-only date bindings, mixed text/number columns,
      // and a SQL export that must re-run without truncating Unicode.
      const big = "库帆'海🚢\n".repeat(6000)
      const iso = '2026-12-03T12:34:56.1234567'
      await run('import', {
        ...data,
        rows: [
          [4, 'long', 1, null, big, '000042'],
          [5, 'numeric', null, null, null, 11],
        ],
      })
      const getRow = async (key: number) =>
        (await run('browse', { ...find, filters: [{ column: 'id', op: 'eq', value: String(key) }] })).rows[0]
      const large = await getRow(4)
      assert.equal(large[4], big)
      assert.equal(large[5], '000042')
      assert.equal((await getRow(5))[5], '11')
      assert.equal(
        await run('apply', {
          ...edits,
          changes: [{ action: 'update', original: large, values: { label: 'large', stamp: iso } }],
        }),
        1,
      )
      const fresh = await getRow(4)
      assert.equal(fresh[3], oracle ? '2026-12-03 12:34:56.123456700' : iso)
      const largeSql = await run('exportTable', {
        id,
        source: { ...find, filters: [{ column: 'id', op: 'eq', value: '4' }] },
        columns: fields,
        expected: 1,
        name: copied,
        format: 'sql',
        safe: true,
      })
      const replay = svc.takeDownload(largeSql!.token!)!
      try {
        await exec(readFileSync(replay.path, 'utf8'))
        const exported = await run('browse', {
          ...page(copied),
          filters: [{ column: 'id', op: 'eq', value: '4' }],
        })
        assert.equal(exported.rows[0][4], big)
      } finally {
        await replay.dispose()
      }
      if (oracle) {
        assert.equal(
          (await run('browse', { ...find, filters: [{ column: 'note', op: 'eq', value: '备注 🚢' }] })).count,
          1,
        )
        await assert.rejects(run('browse', { ...find, sort: { column: 'note', desc: false } }), /大字段/)
      } else {
        await exec('ALTER TABLE ' + name(copied) + ' ADD rv ROWVERSION')
        await run('catalog', { id })
        const snapshot = (await run('browse', page(copied))).rows[0]
        assert.match(String(snapshot.at(-1)), /^0x[0-9A-F]{16}$/i)
        // A write of the same value still changes SQL Server's ROWVERSION.
        await exec('UPDATE ' + name(copied) + ' SET [label]=[label] WHERE id=1')
        await assert.rejects(
          run('apply', {
            id,
            table: copied,
            changes: [{ action: 'delete', original: snapshot, values: {} }],
          }),
          /可能已被修改/,
        )
      }
      await run('apply', {
        ...edits,
        changes: [
          { action: 'delete', original: fresh, values: {} },
          { action: 'delete', original: await getRow(5), values: {} },
        ],
      })
      const count = 2107
      const source = DEMO_ID
      await run('connect', { id: source })
      const sourceTable = 'src_' + seed
      const generated = await run('execute', {
        id: source,
        sql:
          'CREATE TABLE ' +
          sourceTable +
          ' (id INTEGER PRIMARY KEY, msg TEXT); WITH RECURSIVE s(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM s WHERE n<' +
          count +
          ') INSERT INTO ' +
          sourceTable +
          " SELECT n, CASE WHEN n%7=0 THEN NULL ELSE '中文 ⛵ '||n END FROM s",
        maxRows: 1,
        history: false,
      })
      for (const r of generated.results) assert.ifError(r.error)
      const src = (await run('catalog', { id: source })).tables.find((t) => t.name === sourceTable)!
      const transfer = {
        source,
        table: sourceTable,
        target: id,
        destination: bulk,
        mapping: src.columns.map((c) => ({ from: c.name, to: c.name })),
        create: copyColumns(e, src.columns, 'sqlite'),
        expected: count,
        limit: count,
      }
      assert.equal(await run('transfer', transfer), count)
      await run('catalog', { id })
      assert.equal((await run('compareRows', transfer)).count.same, count)
      const target = { id, table: failed, columns: ['id', 'msg'], create: transfer.create }
      const batch = Array.from({ length: 501 }, (_, i) => [i, 'row ' + i])
      batch.push([0, 'duplicate'])
      await assert.rejects(run('import', { ...target, rows: batch }), /501/)
      if (oracle) await assert.rejects(run('import', { ...target, rows: [[0, '']] }), /空字符串/)
      const after = await run('catalog', { id })
      assert.equal(
        after.tables.some(
          (t) => !initial.has(t.name) && (t.name === failed || t.name.startsWith('dbsail_load_')),
        ),
        false,
      )
      const readonly = await run('save', {
        ...input,
        profile: { ...input.profile, name: 'ro', readOnly: true },
      })
      await run('connect', { id: readonly.id })
      assert.equal((await run('browse', { ...find, id: readonly.id })).count, 3)
      await assert.rejects(
        run('execute', { id: readonly.id, sql: 'DELETE FROM ' + name(parent), approved: true, maxRows: 1 }),
        /只读/,
      )
      await assert.rejects(
        run('apply', {
          id: readonly.id,
          table: parent,
          changes: [{ action: 'delete', values: {}, original }],
        }),
        /只读/,
      )
      await run('disconnect', { id: readonly.id })
    },
  )

for (const engine of ['sqlserver', 'oracle'] as const) {
  test(
    engine +
      ' directory reads, exact searches and table counts keep the active schema and temp state unchanged (simulated catalog)',
    async (t) => {
      const p = { ...blankProfile(engine), id: 'db', schema: 'Home', database: 'catalog' }
      const { session, lookups, schema, mssql, browse, denyListing } = simulatedDirectory(p)
      const initial = await session.refresh()
      assert.equal(initial.schema, 'Home')
      assert.deepEqual(
        initial.directory?.schemaStats.find((s) => s.name === schema),
        { name: schema, tables: 1, views: 1 },
      )
      const peers = await browse({ schema })
      assert.deepEqual(
        peers.catalog!.tables.map((t) => [t.schema, t.name]),
        [
          [schema, 'Accounts'],
          [schema, 'Inventory'],
        ],
      )
      assert.equal(p.schema, 'Home')
      const search = { term: 'Inventory', kind: 'view', exact: true, limit: 5, schemas: [schema] }
      const directory = t.mock.method(session.db, 'directory')
      const found = await browse({ search })
      assert.deepEqual(found.matches!.items, [
        { schema, table: 'Inventory', name: 'Inventory', kind: 'view' },
      ])
      assert.equal(directory.mock.callCount(), 1)
      assert.deepEqual(await browse({ search, matchesOnly: true }), { matches: found.matches })
      assert.equal(directory.mock.callCount(), 1)
      await assert.rejects(browse({ schema: 'inaccessible' }))
      await assert.rejects(browse({ database: 'remote', schema }))
      assert.equal((await session.refresh()).schema, 'Home')
      assert.deepEqual(lookups, ['Home', schema, 'Home'])
      if (mssql) {
        denyListing()
        const partial = await session.refresh()
        assert.equal(partial.directory?.limited, true)
        assert.deepEqual(partial.directory?.databases, ['catalog'])
        assert.deepEqual((await session.db.probe()).schemas, ['Home', schema])
        assert.equal((await browse({ schema })).catalog?.tables.length, 2)
      }
    },
  )
}
