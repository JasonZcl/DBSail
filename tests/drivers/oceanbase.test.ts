import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { col, obj } from '../../src/server/drivers/base'
import { blankProfile, DEMO_ID, engineNames, isOceanBase, type ExecArgs } from '../../src/shared/model'
import { allowedType, createSql, newColumn } from '../../src/shared/catalog/design'
import { copyColumns } from '../../src/shared/data/copy'
import { changeSql, columnValue, pageSql, quote } from '../../src/shared/sql/statements'
import { blankSelection, queryText } from '../../src/shared/sql/select'
import { explainPlan } from '../../src/shared/sql/plan'
import { external } from '../fixtures/instances'
import { workspace } from '../fixtures/liveWorkspace'

test('OceanBase MySQL tenants and seekdb support explicit vector dimensions and safe cross-engine mappings', () => {
  assert.equal(blankProfile('oceanbase').user, '')
  assert.equal(blankProfile('seekdb').user, 'root')
  const t = obj('文档', 'table')
  t.columns = [col('id', 'int', { pk: true }), col('向量', 'VECTOR(3)')]
  const view = { table: t.name, size: 20, offset: 0, filters: [], search: '0.5' }
  for (const e of ['oceanbase', 'seekdb'] as const) {
    assert.equal(blankProfile(e).port, 2881)
    assert.equal(allowedType(e, 'VECTOR(16000)'), true)
    for (const type of ['VECTOR(0)', 'VECTOR(16001)', 'VECTOR(-1)', 'VECTOR(3) DEFAULT NULL'])
      assert.equal(allowedType(e, type), false)
    assert.equal(copyColumns(e, t.columns, e === 'seekdb' ? 'oceanbase' : 'seekdb')[1].type, 'VECTOR(3)')
    assert.equal(copyColumns('sqlite', t.columns, e)[1].type, 'TEXT')
    assert.equal(copyColumns('mysql', t.columns, e)[1].type, 'LONGTEXT')
    const vector = { ...newColumn(e), name: '向量', type: 'VECTOR(256)' }
    const sql = createSql(e, t.name, [newColumn(e, true), vector])
    assert.match(sql, /VECTOR\(256\)/)
    assert.doesNotMatch(sql, /ENGINE=/)
    assert.throws(() => createSql(e, t.name, [{ ...vector, primary: true }]), /向量列/)
    for (const value of ['bad', '[1,2]', '[1,true,3]', '[1,2,1e99]', '[1,null,0]', '["3",2,1]', 1])
      assert.throws(() => columnValue(e, 'VECTOR(3)', value), /JSON 数组/)
    assert.equal(columnValue(e, 'VECTOR(3)', null), null)
    assert.equal(columnValue(e, 'VECTOR(3)', '[1,2,3]'), '[1,2,3]')
    const read = pageSql(e, t, view)
    assert.match(read.sql, /ARRAY_MAP/)
    assert.match(read.count, /ARRAY_TO_STRING/)
    assert.match(read.all(['向量']), /CAST\(dbsail_v AS DOUBLE\)/)
    assert.doesNotMatch(read.all(['向量'], true).split(' FROM ')[0], /ARRAY_MAP/)
    assert.deepEqual(read.params, ['%0.5%', '%0.5%'])
    assert.throws(() => pageSql(e, t, { ...view, sort: { column: '向量', desc: true } }), /距离函数/)
    assert.throws(
      () => pageSql(e, t, { ...view, filters: [{ column: '向量', op: 'gt', value: '[1,2,3]' }] }),
      /大小比较/,
    )
    assert.match(queryText(e, [t], blankSelection(t.name)), /ARRAY_MAP/)
    const edit = changeSql(e, t, { action: 'update', original: [1, '[1,2,3]'], values: { 向量: '[2,3,4]' } })
    assert.deepEqual(edit.params, ['[2,3,4]', 1, '[1,2,3]'])
    assert.match(edit.sql, /AND `向量` = \?$/)
  }
  assert.equal(allowedType('mysql', 'VECTOR(256)'), false)
})

const profiles = external.filter((c) => isOceanBase(c.profile.engine))
for (const input of profiles)
  test(
    input.profile.engine + ' · vector precision, parameters, stale writes, plans and round-trip transfer',
    async (t) => {
      const { run, svc, close } = workspace()
      const { engine: e, id } = await run('save', input)
      const table = 'vec_' + randomBytes(6).toString('hex')
      const target = table + '_copy'
      const q = quote(e, table)
      const columns = ['id', 'embedding', 'label']
      const exec = async (sql: string, options: Partial<ExecArgs> = {}) => {
        const result = await run('execute', {
          id,
          sql,
          maxRows: 500,
          approved: true,
          history: false,
          ...options,
        })
        for (const r of result.results) assert.ifError(r.error)
        return result.results.at(-1)!
      }
      t.after(async () => {
        try {
          await svc.request('transaction', { id, action: 'rollback' })
          for (const name of [target, table]) await exec('DROP TABLE IF EXISTS ' + quote(e, name))
        } finally {
          await close()
        }
      })
      const cat = await run('connect', { id })
      assert.match(cat.version, new RegExp('^' + engineNames[e] + ' '))
      await exec(
        createSql(e, table, [
          { ...newColumn(e, true), auto: false },
          { ...newColumn(e), name: 'embedding', type: 'VECTOR(3)' },
          { ...newColumn(e), name: 'label' },
        ]),
      )
      const source = (await run('catalog', { id })).tables.find((s) => s.name === table)!
      assert.equal(source.transactional, true)
      assert.equal(source.columns[1].type, 'VECTOR(3)')
      const value = '[1,2.3456789,3]'
      const page = { id, table, offset: 0, size: 20, search: '', filters: [] }
      await run('import', {
        id,
        table,
        columns,
        rows: [
          [1, value, '甲'],
          [2, null, '空'],
          [3, '[0,0,1]', '乙'],
        ],
      })
      const first = await run('browse', page)
      const row = first.rows[0]
      assert.equal(first.count, 3)
      assert.equal(first.rows[1][1], null)
      assert.deepEqual(JSON.parse(String(row[1])).map(Math.fround), [1, Math.fround(2.3456789), 3])
      assert.equal((await run('browse', { ...page, search: '2.34567' })).count, 1)
      assert.equal(
        (await run('browse', { ...page, filters: [{ column: 'embedding', op: 'eq', value }] })).count,
        1,
      )
      const raw = await exec('SELECT embedding FROM ' + q + ' WHERE id=1')
      assert.match(raw.notice ?? '', /向量/)
      const spec = blankSelection(table)
      spec.filters.push({ at: 0, column: 'embedding', op: 'contains', value: '2.34567' })
      assert.deepEqual((await exec(queryText(e, [source], spec))).rows, [row])
      const parameters = [{ name: 'vector', value }]
      const distance =
        'SELECT id, L2_DISTANCE(embedding,:vector) AS dist FROM ' +
        q +
        ' WHERE embedding IS NOT NULL ORDER BY dist LIMIT 1'
      const nearest = await exec(distance, { parameters })
      assert.equal(nearest.rows[0][0], 1)
      assert.ok(Number(nearest.rows[0][1]) < 0.000001)
      const plan = explainPlan(
        e,
        await exec('SELECT * FROM ' + q + ' WHERE id=:id', {
          parameters: [{ name: 'id', value: 1 }],
          explain: true,
        }),
      )
      assert.ok(plan.steps.some((s) => s.kind === 'index' && s.relation === table))
      const change = {
        id,
        table,
        changes: [{ action: 'update' as const, original: row, values: { label: '更新' } }],
      }
      await run('transaction', { id, action: 'begin' })
      assert.equal(await run('apply', change), 1)
      const bad = await svc.request('import', { id, table, columns, rows: [[9, '[1,2]', '坏']] })
      assert.match(bad.error ?? '', /JSON 数组/)
      assert.equal((await run('browse', page)).rows[0][2], '更新')
      await run('transaction', { id, action: 'rollback' })
      assert.deepEqual((await run('browse', page)).rows[0], row)
      // Both values print as 2.34568 in the default wire representation.
      await exec('UPDATE ' + q + " SET embedding='[1,2.3456795,3]' WHERE id=1")
      assert.match((await svc.request('apply', change)).error ?? '', /已被修改/)
      const updated = await run('browse', page)
      assert.notEqual(updated.rows[0][1], row[1])
      const exported = await run('exportTable', {
        id,
        source: page,
        columns,
        expected: 3,
        name: table,
        format: 'sql',
        safe: true,
      })
      const file = svc.takeDownload(exported!.token!)!
      try {
        assert.ok(readFileSync(file.path, 'utf8').includes(String(updated.rows[0][1])))
      } finally {
        await file.dispose()
      }
      const transfer = {
        source: id,
        table,
        target: DEMO_ID,
        destination: target,
        create: copyColumns('sqlite', source.columns, e),
        mapping: columns.map((name) => ({ from: name, to: name })),
        limit: 10,
        expected: 3,
      }
      await run('connect', { id: DEMO_ID })
      assert.equal(await run('transfer', transfer), 3)
      await run('catalog', { id: DEMO_ID })
      assert.deepEqual((await run('browse', { ...page, id: DEMO_ID, table: target })).rows, updated.rows)
      assert.equal(
        await run('transfer', {
          ...transfer,
          source: DEMO_ID,
          table: target,
          target: id,
          create: copyColumns(e, source.columns, e),
        }),
        3,
      )
      await run('catalog', { id })
      assert.deepEqual((await run('browse', { ...page, table: target })).rows, updated.rows)
    },
  )
