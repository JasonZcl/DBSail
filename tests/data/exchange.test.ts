import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { external } from '../fixtures/instances'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { unzipSync, strFromU8 } from 'fflate'
import { parseFile, serialize, workbook } from '../../src/shared/data/exchange'
import { copySql, fileColumns } from '../../src/shared/data/copy'
import { newColumn, createSql, alterSql } from '../../src/shared/catalog/design'
import { DEMO_ID, engines, queryOnly, type Method, type Output, type Params } from '../../src/shared/model'
import { quote } from '../../src/shared/sql/statements'
import { Service } from '../../src/server/service'
import { spawnNode } from '../../src/server/bridge'

test('File exchange preserves Unicode, quotes and long integers, escapes spreadsheet formulas', () => {
  const data = parseFile('\uFEFFid,city,remark\r\n002,北京,"A,B\nC"\r\n003,,=1+1', 'csv', true)
  assert.deepEqual(data.rows, [
    ['002', '北京', 'A,B\nC'],
    ['003', null, '=1+1'],
  ])
  assert.equal(parseFile('[{"id":9007199254740993}]', 'json').rows[0][0], '9007199254740993')
  assert.throws(() => parseFile('a,a\nx,y', 'csv'), /重复/)
  assert.throws(() => parseFile('a,b\n1', 'csv'), /列数/)
  const csv = serialize('csv', data.columns, data.rows, 'sqlite', 'cities')
  assert.match(String(csv), /'=1\+1/)
  const zip = unzipSync(workbook(data.columns, data.rows))
  const sheet = strFromU8(zip['xl/worksheets/sheet1.xml'])
  assert.match(sheet, /inlineStr/)
  assert.match(sheet, /北京/)
  assert.doesNotMatch(sheet, /<f>/)
  assert.ok(strFromU8(zip['xl/workbook.xml']).includes('DBSail'))
})
test('Designers generate dialect-specific identifiers, constraints and indexes', () => {
  for (const e of engines) {
    const pk = newColumn(e, true)
    const text = { ...newColumn(e), name: 'name', value: "O'Reilly" }
    if (queryOnly(e)) {
      assert.throws(() => createSql(e, 'order', [pk, text]), /只读/)
      continue
    }
    const ddl = createSql(e, 'order', [pk, text])
    assert.match(ddl, /PRIMARY KEY/)
    assert.match(ddl, /O''Reilly/)
    if (e === 'duckdb') assert.doesNotMatch(ddl, /AUTO_INCREMENT|IDENTITY/)
    else if (e === 'sqlserver') assert.match(ddl, /\[id\] INT IDENTITY\(1,1\)/)
    else
      assert.match(
        ddl,
        e === 'postgres' || e === 'cockroachdb' || e === 'oracle' || e === 'firebird'
          ? /AS IDENTITY/
          : e === 'sqlite'
            ? /AUTOINCREMENT/
            : /AUTO_INCREMENT/,
      )
    assert.throws(() => createSql(e, 'bad', [text, text]), /重复/)
    assert.match(alterSql(e, 'order', 'index', text, ['name'], 'index_name', true), /^CREATE UNIQUE INDEX/)
  }
})
test('New destination schemas validate identifiers and types, preserving leading zeros', () => {
  const columns = fileColumns(
    'postgres',
    ['id', 'code', 'flag'],
    [
      [1, '00001', true],
      [2, '00100', false],
    ],
  )
  assert.deepEqual(
    columns.map((c) => c.type),
    ['BIGINT', 'TEXT', 'BOOLEAN'],
  )
  assert.match(copySql('postgres', 'a"b', columns), /"a""b"/)
  assert.throws(
    () => copySql('postgres', 'test', [{ ...columns[0], type: 'INTEGER, not_a_column TEXT' }]),
    /类型/,
  )
  assert.throws(() => copySql('postgres', '中'.repeat(22), columns), /长度/)
})
if (external.length)
  test('Real worker IPC and cross-engine transfer from SQLite through configured servers', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'dbsail-cross-'))
    const svc = new Service({
      root,
      shared: join(root, 'team'),
      user: 'lab',
      mode: 'local',
      spawn: spawnNode,
    })
    const run = async <M extends Method>(m: M, p: Params<M>): Promise<Output<M>> => {
      const res = await svc.request(m, p)
      assert.equal(res.ok, true, res.error)
      return res.data as Output<M>
    }
    const sql = async (id: string, sql: string) => {
      const res = await run('execute', { id, sql, maxRows: 200, approved: true })
      for (const r of res.results) assert.ifError(r.error)
      return res.results[0]
    }
    let source = DEMO_ID,
      table = 'customers'
    await run('connect', { id: source })
    const mappings = [
      { from: 'id', to: 'id' },
      { from: 'name', to: 'name' },
      { from: 'city', to: 'city' },
    ]
    const cleanup: { id: string; drop: string }[] = []
    t.after(async () => {
      try {
        for (const item of cleanup) await sql(item.id, item.drop)
      } finally {
        await svc.close()
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
      }
    })
    for (const input of external) {
      const { id, engine } = await run('save', input)
      await run('connect', { id })
      const q = (n: string) => quote(engine, n)
      const name = 'transfer_' + randomBytes(7).toString('hex')
      const create = createSql(engine, name, [
        newColumn(engine, true),
        { ...newColumn(engine), name: 'name' },
        { ...newColumn(engine), name: 'city' },
      ])
      await sql(id, create)
      cleanup.push({ id, drop: 'DROP TABLE IF EXISTS ' + q(name) })
      await run('catalog', { id })
      const args = { source, table, target: id, destination: name, mapping: mappings, limit: 100 }
      assert.equal(await run('transfer', args), 24)
      assert.equal((await sql(id, 'SELECT name FROM ' + q(name) + ' ORDER BY id')).rows[0][0], '林知夏')
      const dup = await svc.request('transfer', args)
      assert.equal(dup.ok, false)
      assert.equal(Number((await sql(id, 'SELECT COUNT(*) FROM ' + q(name))).rows[0][0]), 24)
      const destination = name + '_new'
      const columns = [
        { name: 'id', type: 'BIGINT', primary: true, required: true },
        { name: 'name', type: 'TEXT', primary: false, required: true },
        { name: 'city', type: 'TEXT', primary: false, required: false },
      ]
      cleanup.push({ id, drop: 'DROP TABLE IF EXISTS ' + q(destination) })
      const automatic = { ...args, create: columns, destination, expected: 24 }
      assert.equal((await svc.request('transfer', { ...automatic, expected: 23 })).ok, false)
      assert.equal(await run('transfer', automatic), 24)
      const fresh = await run('catalog', { id })
      assert.equal(fresh.tables.find((t) => t.name === destination)?.columns[0].pk, true)
      assert.equal(
        (await sql(id, 'SELECT name FROM ' + q(destination) + ' ORDER BY id')).rows[0][0],
        '林知夏',
      )
      source = id
      table = name
    }
  })

test('JSON decimal import preserves long fractions, exponents and nested numeric tokens', () => {
  const numeric = '0.123456789012345678901234567890'
  const obj = `{"order":9007199254740993,"price":${numeric},"metrics":[1e-430,1e400,2.5,"003"]}`
  const data = parseFile(
    `[{"x":${numeric},"plain":2.500,"tiny":1e-430,"big":1e400,"payload":${obj},"rawJSON":"test"}]`,
    'json',
  )
  assert.deepEqual(data.rows[0], [numeric, 2.5, '1e-430', '1e400', obj, 'test'])
  assert.throws(() => parseFile('[9007199254740993]', 'json'), /对象数组/)
})
