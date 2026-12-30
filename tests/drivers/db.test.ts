import { external } from '../fixtures/instances'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { Session } from '../../src/server/session'
import { seedDemo } from '../../src/server/demo'
import { isPg, blankProfile, type Profile } from '../../src/shared/model'
import { recipes } from '../../src/shared/demo'
import { relationQuery, relations, resultOrigin } from '../../src/shared/sql/joins'
import { copyColumns } from '../../src/shared/data/copy'
import { quote } from '../../src/shared/sql/statements'
import { blankSelection, queryText, relatedTables } from '../../src/shared/sql/select'

for (const input of [{ profile: blankProfile('sqlite'), password: '' }, ...external]) {
  const engine = input.profile.engine
  test(
    engine + ' · schema, queries, optimistic edits, transactions, imports and read-only mode',
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'dbsail-test-'))
      const p: Profile = { ...input.profile, id: 'example' }
      if (engine === 'sqlite') {
        p.file = join(root, 'test.db')
        writeFileSync(p.file, '')
      }
      const db = new Session(p, input.password)
      const suffix = randomBytes(6).toString('hex')
      const parent = 'test_parent_' + suffix,
        child = 'test_child_' + suffix
      const copied = 'copy_' + suffix
      const multi = 'multi_' + suffix,
        multiChild = 'child_multi_' + suffix
      const q = (n: string) => quote(engine, n)
      const query = async (sql: string) => {
        const r = await db.execute({ sql, maxRows: 20, approved: true })
        for (const item of r.results) assert.ifError(item.error)
        return r.results.at(-1)!
      }
      t.after(async () => {
        try {
          await query(
            'DROP TABLE IF EXISTS ' +
              q(multiChild) +
              '; DROP TABLE IF EXISTS ' +
              q(multi) +
              '; DROP TABLE IF EXISTS ' +
              q(copied) +
              '; DROP TABLE IF EXISTS ' +
              q(child) +
              '; DROP TABLE IF EXISTS ' +
              q(parent),
          )
        } finally {
          await db.close()
          rmSync(root, { recursive: true, force: true })
        }
      })
      await db.connect()
      const collation =
        engine === 'sqlite'
          ? ' COLLATE NOCASE'
          : isPg(engine)
            ? ''
            : ' CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci'
      await query(`CREATE TABLE ${q(parent)} (id INTEGER PRIMARY KEY, name VARCHAR(150)${collation} NOT NULL UNIQUE, val DECIMAL(12,2), txt VARCHAR(20));
      CREATE TABLE ${q(child)} (id INTEGER PRIMARY KEY,pid INTEGER, FOREIGN KEY(pid) REFERENCES ${q(parent)}(id));`)
      const cat = await db.refresh()
      const parentInfo = cat.tables.find((tab) => tab.name === parent)!
      assert.equal(parentInfo.columns[0].pk, true)
      assert.ok(parentInfo.indexes.some((i) => i.unique))
      assert.equal(cat.tables.find((tab) => tab.name === child)!.refs[0].table, parent)
      assert.match(await db.ddl(parent), /CREATE TABLE/i)
      assert.equal(
        await db.importRows({
          id: p.id,
          table: parent,
          columns: ['id', 'name', 'val'],
          rows: [
            [1, "O'Neil", 12.5],
            [2, '中文 %_!', 33],
            [3, 'b', 23],
          ],
        }),
        3,
      )
      const aliased = await query(
        `SELECT a.id AS code,a.name AS display_name,a.id+9 AS id FROM ${q(parent)} AS a WHERE a.id=2`,
      )
      const base = resultOrigin(cat.tables, aliased.fields, aliased.rows[0], 1)
      // CockroachDB may omit table OIDs for projected expressions.
      if (engine === 'cockroachdb' && !aliased.fields[1].origin) assert.equal(base, undefined)
      else {
        assert.equal(base?.table.name, parent)
        assert.equal(base?.column.name, 'name')
        assert.deepEqual(base?.primary, [{ column: 'id', op: 'eq', value: '2' }])
        assert.deepEqual(base?.same, [{ column: 'name', op: 'eq', value: '中文 %_!' }])
      }
      assert.equal(resultOrigin(cat.tables, aliased.fields, aliased.rows[0], 2), undefined)
      const browse = { id: p.id, table: parent, search: '', filters: [], size: 20, offset: 0 }
      assert.equal((await db.browse({ ...browse, search: '%_!' })).count, 1)
      const page = await db.browse({
        ...browse,
        filters: [{ column: 'val', op: 'gt', value: '15' }],
        sort: { column: 'id', desc: true },
      })
      assert.equal(page.count, 2)
      assert.equal(Number(page.rows[0][0]), 3)
      // A different writer changes case only. A case-insensitive WHERE
      // predicate must not silently accept the stale snapshot.
      const writer = new Session(p, input.password)
      try {
        await writer.connect()
        const changed = await writer.execute({
          sql: `UPDATE ${q(parent)} SET name='B' WHERE id=3`,
          maxRows: 1,
          approved: true,
        })
        assert.ifError(changed.results[0].error)
      } finally {
        await writer.close()
      }
      if (!isPg(engine))
        assert.equal(Number((await query(`SELECT COUNT(*) FROM ${q(parent)} WHERE name='b'`)).rows[0][0]), 1)
      await assert.rejects(
        () =>
          db.apply({
            id: p.id,
            table: parent,
            changes: [
              { action: 'update', original: page.rows[1], values: { name: 'first write' } },
              { action: 'update', original: page.rows[0], values: { name: 'second write' } },
            ],
          }),
        /第 2 项/,
      )
      assert.deepEqual((await query(`SELECT name FROM ${q(parent)} WHERE id IN(2,3) ORDER BY id`)).rows, [
        ['中文 %_!'],
        ['B'],
      ])
      await query(`UPDATE ${q(parent)} SET name='b' WHERE id=3`)
      assert.equal(
        await db.apply({
          id: p.id,
          table: parent,
          changes: [{ action: 'update', original: page.rows[0], values: { name: 'updated' } }],
        }),
        1,
      )
      await assert.rejects(
        () =>
          db.apply({
            id: p.id,
            table: parent,
            changes: [{ action: 'delete', original: page.rows[0], values: {} }],
          }),
        /原始记录/,
      )
      await db.transaction('begin')
      await db.apply({
        id: p.id,
        table: parent,
        changes: [{ action: 'insert', values: { id: 4, name: 'insert' } }],
      })
      assert.equal((await db.browse(browse)).count, 4)
      await db.transaction('rollback')
      assert.equal((await db.browse(browse)).count, 3)
      await assert.rejects(() =>
        db.importRows({
          id: p.id,
          table: parent,
          columns: ['id', 'name'],
          rows: [
            [10, 't'],
            [2, 'dup'],
          ],
        }),
      )
      assert.equal((await db.browse(browse)).count, 3)
      const result = await db.execute({ sql: 'SELECT * FROM ' + q(parent), maxRows: 2 })
      assert.equal(result.results[0].rows.length, 2)
      assert.equal(result.results[0].more, true)
      const bound = await db.execute({
        sql: 'SELECT name FROM ' + q(parent) + ' WHERE name=:name OR name=:name',
        parameters: [{ name: 'name', value: "O'Neil" }],
        maxRows: 20,
      })
      assert.deepEqual(bound.results[0].rows, [["O'Neil"]])
      assert.ok(!bound.results[0].sql.includes("O'Neil"))
      const safety = await db.execute({
        sql: 'SELECT name FROM ' + q(parent) + ' WHERE name=:name',
        parameters: [{ name: 'name', value: "O'Neil;!" }],
        maxRows: 20,
      })
      assert.ifError(safety.results[0].error)
      assert.equal(safety.results[0].rows.length, 0)
      await assert.rejects(
        () =>
          db.execute({
            sql: 'INSERT INTO ' + q(parent) + " (id,name) VALUES(25,'pending'); SELECT :missing",
            maxRows: 10,
          }),
        /缺少/,
      )
      assert.equal((await db.browse(browse)).count, 3)
      const plan = await db.execute({ sql: 'SELECT * FROM ' + q(parent), maxRows: 10, explain: true })
      assert.ok(plan.results[0].rows.length)
      assert.equal((await query('SELECT 9007199254740993 AS bigval')).rows[0][0], '9007199254740993')
      assert.ok(
        (await db.execute({ sql: 'SELECT * FROM never_here_' + suffix, maxRows: 20 })).results[0].error,
      )
      const ro = new Session({ ...p, readOnly: true }, input.password)
      try {
        await ro.connect()
        await assert.rejects(
          () => ro.execute({ sql: 'DELETE FROM ' + q(parent), maxRows: 10, approved: true }),
          /只读/,
        )
        assert.equal((await ro.browse(browse)).count, 3)
      } finally {
        await ro.close()
      }
      await assert.rejects(() => db.execute({ sql: 'DELETE FROM ' + q(parent), maxRows: 5 }), /确认/)
      await db.transaction('begin')
      assert.equal((await db.refresh()).transaction, true)
      const duplicate =
        (engine === 'sqlite' ? 'INSERT OR ROLLBACK' : 'INSERT') +
        ' INTO ' +
        q(parent) +
        " (id,name) VALUES (1,'duplicate')"
      assert.ok((await db.execute({ sql: duplicate, maxRows: 10 })).results[0].error)
      await assert.rejects(() => db.execute({ sql: 'SELECT 1', maxRows: 10 }), /回滚/)
      await assert.rejects(() => db.transaction('commit'), /回滚/)
      assert.equal(await db.transaction('rollback'), false)
      assert.equal((await db.refresh()).transaction, false)
      const old = (await db.browse(browse)).rows[0]
      await db.apply({ id: p.id, table: parent, changes: [{ action: 'delete', values: {}, original: old }] })
      assert.equal((await db.browse(browse)).count, 2)
      const create = copyColumns(engine, parentInfo.columns.slice(0, 2))
      const load = {
        id: p.id,
        table: copied,
        columns: ['id', 'name'],
        create,
        rows: [
          [10, '一'],
          [10, '二'],
        ],
      }
      const before = (await db.refresh()).tables.filter((t) => t.name.startsWith('dbsail_load_')).length
      await assert.rejects(() => db.importRows(load))
      const after = (await db.refresh()).tables
      assert.equal(
        after.some((t) => t.name === copied),
        false,
      )
      assert.equal(after.filter((t) => t.name.startsWith('dbsail_load_')).length, before)
      assert.equal(
        await db.importRows({
          ...load,
          rows: [
            [10, '一'],
            [11, '二'],
          ],
        }),
        2,
      )
      await assert.rejects(() => db.importRows(load))
      assert.equal(Number((await query('SELECT COUNT(*) FROM ' + q(copied))).rows[0][0]), 2)
      const copiedTable = (await db.refresh()).tables.find((t) => t.name === copied)!
      assert.equal(copiedTable.columns[0].pk, true)
      assert.equal((await db.browse({ ...browse, table: copied })).rows[1][1], '二')
      await query(`CREATE TABLE ${q(multi)} (a INT NOT NULL, b INT NOT NULL, PRIMARY KEY(a,b));
      CREATE TABLE ${q(multiChild)} (pa INT,pb INT, FOREIGN KEY(pa,pb) REFERENCES ${q(multi)}(a,b));
      INSERT INTO ${q(multi)} VALUES (1,1),(1,2),(2,2);
      INSERT INTO ${q(multiChild)} VALUES (1,2);`)
      const composite = relations((await db.refresh()).tables).filter((r) => r.from === multiChild)
      assert.equal(composite.length, 1)
      assert.equal(composite[0].pairs.length, 2)
      const joined = await query(relationQuery(engine, composite[0]))
      assert.deepEqual(
        joined.rows.map((row) => row.map(Number)),
        [[1, 2, 1, 2]],
      )
      const tables = (await db.refresh()).tables
      const spec = blankSelection(multiChild)
      spec.joins = relatedTables(tables, [multiChild])
      spec.selection = [
        { at: 1, column: 'a', fn: '', order: '' },
        { at: 1, column: 'b', fn: 'SUM', order: 'DESC' },
      ]
      spec.filters = [{ at: 0, column: 'pb', op: 'gte', value: '2' }]
      const aggregate = await query(queryText(engine, tables, spec))
      assert.deepEqual(aggregate.rows[0].map(Number), [1, 2])
    },
  )
}
test('built-in database is reproducible and example scripts are live', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-demo-'))
  const file = join(root, 'demo.db')
  seedDemo(file)
  const db = new Session({ ...blankProfile('sqlite'), file })
  try {
    const cat = await db.connect()
    assert.equal(cat.tables.length, 10)
    for (const { sql } of recipes) {
      const r = await db.execute({ sql, maxRows: 100 })
      assert.ok(r.results[0].rows.length)
    }
    const result = await db.execute({
      sql: "ATTACH DATABASE ':memory:' AS extradb",
      approved: true,
      maxRows: 10,
    })
    assert.ok(result.results[0].error)
  } finally {
    await db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
