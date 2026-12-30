import test from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../../src/server/validation'
import { blankProfile, type Cell, type Change, type Table, type Column } from '../../src/shared/model'
import { editLayout, reviewRowsSql, reviewGroupSize } from '../../src/shared/sql/statements'
import { updateRows, stepEdits, type History } from '../../src/ui/grid/edit/gridEdits'
import {
  canDropField,
  pendingSnapshot,
  compareRow,
  dropField,
  reconcile,
  replaceBaseline,
  reviewItems,
  matchesReview,
} from '../../src/ui/grid/edit/changeReview'
import { workspace } from '../fixtures/liveWorkspace'

const col = (name: string, pk = false): Column => ({
  name,
  type: 'text',
  pk,
  nullable: !pk,
  auto: false,
  generated: false,
  default: null,
})
const columns = [col('key one', true), col('code', true), col('name'), col('status')]
const t: Table = { name: 'invoices', kind: 'table', schema: 'main', columns, refs: [], indexes: [] }

test('Draft backup retains only staged changes and original field shape, including default and NULL', () => {
  const secret = 'not-exported'
  const fields = [
    { ...col('id', true), comment: secret },
    { ...col('__proto__'), origin: { table: secret, column: 'name' } },
  ]
  const entry: Change = { action: 'insert', values: { id: 'new', ['__proto__']: null } }
  assert.equal(canDropField(entry, fields[0]), false)
  assert.equal(canDropField(entry, { ...fields[0], auto: true }), true)
  assert.equal(canDropField(entry, { ...fields[0], default: '0' }), true)
  assert.equal(canDropField(entry, fields[1]), true)
  assert.equal(canDropField(entry, col('not-entered')), false)
  const json = pendingSnapshot('work', fields, {
    2: { action: 'delete', original: ['abc', null], values: {} },
    [-1]: entry,
    [-2]: { action: 'insert', values: {} },
  })
  assert.ok(!json.includes(secret))
  const file = JSON.parse(json)
  assert.equal(file.changes.length, 3)
  assert.deepEqual(file.changes[0].original, ['abc', null])
  assert.deepEqual(file.changes[1].values, [
    { column: 'id', value: 'new' },
    { column: '__proto__', value: null },
  ])
  assert.deepEqual(file.changes[2].values, [])
})

test('Edit validation and bulk staging preserve arbitrary field names without changing object prototypes', () => {
  const values = Object.fromEntries([
    ['__proto__', 'one'],
    ['toString', null],
    ['constructor', 'three'],
  ])
  for (const input of [values, Object.entries(values)]) {
    const args = { id: 'demo', table: 't', changes: [{ action: 'insert', values: input }] }
    const result = validate('apply', args) as { changes: Change[] }
    assert.deepEqual(result.changes[0].values, values)
    assert.strictEqual(Object.getPrototypeOf(result.changes[0].values), Object.prototype)
  }
  const edits = updateRows([['old']], {}, [0], col('__proto__'), 0, 'new')
  assert.deepEqual(Object.entries(edits[0].values), [['__proto__', 'new']])
  assert.deepEqual(updateRows([['old']], edits, [0], col('__proto__'), 0, 'old'), {})
  for (const input of [
    [
      ['name', 'one'],
      ['name', 'two'],
    ],
    null,
    'x',
    [[1, 'bad']],
    [['x', {}]],
    { bad: [1] },
  ]) {
    assert.throws(() =>
      validate('apply', { id: 'demo', table: 't', changes: [{ action: 'insert', values: input }] }),
    )
  }
})

test('Point checks require the complete ordered primary key and bound parameters', () => {
  const key: [string, Cell][] = [
    ['key one', "Ann's"],
    ['code', 900],
  ]
  for (const engine of [
    'sqlite',
    'duckdb',
    'postgres',
    'cockroachdb',
    'mysql',
    'mariadb',
    'tidb',
    'seekdb',
    'oceanbase',
    'sqlserver',
    'oracle',
    'firebird',
  ] as const) {
    const table = { ...t, catalog: engine === 'duckdb' ? 'a.b' : undefined }
    const stmt = reviewRowsSql(engine, table, [key])
    assert.deepEqual(stmt.params, ["Ann's", 900])
    assert.doesNotMatch(stmt.sql, /Ann/)
    assert.match(stmt.sql, /WHERE .+ = .+ AND .+ = /)
    assert.match(stmt.sql, /TOP \(2\)|TOP 2|LIMIT 2|FETCH FIRST 2 ROWS ONLY/)
    if (engine === 'duckdb') assert.match(stmt.sql, /"a.b"\."main"\."invoices"/)
  }
  for (const keys of [[], [key[0]], [key[1], key[0]], [key[0], ['code', null]]] as [string, Cell][][])
    assert.throws(() => reviewRowsSql('sqlite', t, [keys]))
  assert.throws(() => reviewRowsSql('sqlite', { ...t, kind: 'view' }, [key]))
  assert.throws(() =>
    reviewRowsSql('sqlite', { ...t, columns: [{ ...columns[0], type: 'blob' }, ...columns.slice(1)] }, [key]),
  )
  assert.notEqual(editLayout(t), editLayout({ ...t, columns: [...columns].reverse() }))
  assert.notEqual(editLayout(t), editLayout({ ...t, columns: [col('key one'), ...columns.slice(1)] }))
  assert.throws(() =>
    validate('reviewRows', { id: 'demo', table: 't', keys: [[key[0], key[0]]], layout: editLayout(t) }),
  )
})

for (const engine of ['sqlite', 'duckdb'] as const)
  test(
    engine +
      ' · conflict identifies the rolled-back operation, targeted re-read retains scope and detects stale layouts',
    async (ctx) => {
      const { svc, run, close } = workspace()
      ctx.after(close)
      const { id } = await run('save', {
        profile: { ...blankProfile(engine), file: engine === 'sqlite' ? 'check.db' : 'check.duckdb' },
        create: true,
      })
      await run('connect', { id })
      const exec = async (sql: string) => {
        const r = await run('execute', { id, sql, approved: true, maxRows: 50 })
        for (const result of r.results) assert.ifError(result.error)
      }
      const table = 'items'
      await exec(
        `CREATE TABLE items (k INTEGER, region VARCHAR(16), name VARCHAR(64), "__proto__" VARCHAR(80), PRIMARY KEY(k,region))`,
      )
      await exec(`INSERT INTO items VALUES (1,'A','old 1','a'),(1,'B','old 2','b')`)
      await run('catalog', { id })
      const read = () => run('browse', { id, table, search: '', offset: 0, size: 10, filters: [] })
      const page = await read()
      const layout = page.editLayout!
      const key: [string, Cell][] = [
        ['k', 1],
        ['region', 'B'],
      ]
      const refresh = async () => (await run('reviewRows', { id, table, keys: [key], layout }))[0]
      assert.deepEqual(await refresh(), page.rows[1])
      await exec(`UPDATE items SET name='someone else' WHERE region='B'`)
      await exec(
        `CREATE TEMPORARY TABLE items(k INTEGER, region VARCHAR(16), name VARCHAR(64), "__proto__" VARCHAR(80))`,
      )
      await exec(`INSERT INTO items VALUES(1,'B','temporary','temp')`)
      await run('catalog', { id })
      const changes: Change[] = page.rows.map((original, i) => ({
        original,
        action: 'update',
        values: Object.fromEntries([
          ['__proto__', 'p' + i],
          ['name', 'new ' + i],
        ]),
      }))
      const conflict = await svc.request('apply', { id, table, changes, layout })
      assert.equal(conflict.ok, false)
      assert.equal(conflict.code, 'ROW_CONFLICT', conflict.error)
      assert.equal(conflict.changeIndex, 1)
      assert.deepEqual((await read()).rows[0], page.rows[0])
      const row = await refresh()
      assert.deepEqual(row, [1, 'B', 'someone else', 'b'])
      await assert.rejects(() => run('reviewRows', { id, table, keys: [[key[0]]], layout }))
      await assert.rejects(() => run('reviewRows', { id, table, keys: [key], layout: 'wrong' }))
      await assert.rejects(() => run('apply', { id, table, changes, layout: 'wrong' }))
      const many = await run('reviewRows', {
        id,
        table,
        layout,
        keys: [key, [key[0], ['region', 'C']], [key[0], ['region', 'A']]],
      })
      assert.deepEqual(many, [row, null, page.rows[0]])
      await assert.rejects(() => run('reviewRows', { id, table, layout, keys: [key, key] }), /重复/)
      const batch = Array.from(
        { length: 130 },
        (_, i) =>
          [
            ['k', i + 2],
            ['region', 'X'],
          ] as [string, Cell][],
      )
      batch[63] = key
      batch[64] = [key[0], ['region', 'A']]
      const around = await run('reviewRows', { id, table, layout, keys: batch })
      assert.equal(around.length, 130)
      assert.deepEqual(around.slice(62, 66), [null, row, page.rows[0], null])
      assert.equal(around.filter(Boolean).length, 2)
      changes[1] = { ...changes[1], original: row! }
      await run('transaction', { id, action: 'begin' })
      assert.equal(await run('apply', { id, table, changes, layout }), 2)
      assert.deepEqual(await refresh(), [1, 'B', 'new 1', 'p1'])
      await run('transaction', { id, action: 'rollback' })
      assert.deepEqual(await refresh(), row)
      const duplicate = await svc.request('apply', {
        id,
        table,
        changes: [changes[0], { action: 'insert', values: { k: 1, region: 'A' } }],
        layout,
      })
      assert.equal(duplicate.code, 'CHANGE_FAILED', duplicate.error)
      assert.equal(duplicate.changeIndex, 1)
      assert.deepEqual((await read()).rows[0], page.rows[0])
      await exec('DROP TABLE items')
      await exec('ALTER TABLE items ADD COLUMN more INTEGER')
      await run('catalog', { id })
      await assert.rejects(refresh, /表结构/)
      await assert.rejects(() => run('apply', { id, table, changes, layout }), /表结构/)
    },
  )

test('Batched reads bound placeholders, quote identifiers, and compare full ordered keys in one statement', () => {
  assert.equal(reviewGroupSize(1), 64)
  assert.equal(reviewGroupSize(16), 32)
  assert.equal(reviewGroupSize(512), 1)
  const keys: [string, Cell][][] = [
    [
      ['key one', 1],
      ['code', 'X'],
    ],
    [
      ['key one', 1],
      ['code', "Y's"],
    ],
  ]
  const statement = reviewRowsSql('postgres', t, keys)
  assert.match(statement.sql, /\("key one" = \$1 AND "code" = \$2\) OR \("key one" = \$3 AND "code" = \$4\)/)
  assert.deepEqual(statement.params, [1, 'X', 1, "Y's"])
  assert.throws(() => reviewRowsSql('postgres', t, []))
  assert.throws(() =>
    reviewRowsSql(
      'postgres',
      t,
      Array.from({ length: 65 }, () => keys[0]),
    ),
  )
  assert.throws(() =>
    validate('reviewRows', {
      id: 'demo',
      table: 't',
      layout: editLayout(t),
      keys: Array(1001).fill(keys[0]),
    }),
  )
})

test('Only overlapping changes need a decision. An explicit local merge does not mutate the original or database snapshot', () => {
  const original: Cell[] = ['k', 1, 'old', null]
  const edit: Change = { action: 'update', original, values: { name: 'local', status: '' } }
  const live: Cell[] = ['k', 1, 'external', null]
  const fields = compareRow(t, edit, live)
  assert.deepEqual(
    fields.map((f) => f.conflict),
    [false, false, true, false],
  )
  assert.throws(() => reconcile(t, edit, live, new Map()))
  assert.deepEqual(reconcile(t, edit, live, new Map([['name', 'theirs']])), {
    ...edit,
    original: live,
    values: { status: '' },
  })
  assert.deepEqual(reconcile(t, edit, live, new Map([['name', 'mine']])), { ...edit, original: live })
  assert.equal(reconcile(t, edit, ['k', 1, 'local', ''], new Map()), undefined)
  assert.throws(() => reconcile(t, edit, ['K', 1, 'local', ''], new Map()))
  assert.throws(() => reconcile(t, edit, ['k', 1], new Map()))
  assert.throws(() => reconcile(t, { ...edit, action: 'delete' }, live, new Map()))
  assert.deepEqual(original, ['k', 1, 'old', null])
  assert.deepEqual(live, ['k', 1, 'external', null])
  const items = reviewItems(
    'sqlite',
    t,
    { 5: edit, [-1]: { action: 'insert', values: {} }, 0: { action: 'delete', original, values: {} } },
    100,
  )
  assert.deepEqual(
    items.map((i) => i.id),
    [0, 5, -1],
  )
  assert.ok(matchesReview(items[1], 'old'))
  assert.ok(matchesReview(items[1], 'local'))
  assert.equal(matchesReview(items[1], 'external'), false)
  const partial = dropField(edit, 'name')!
  assert.deepEqual(partial.values, { status: '' })
  assert.equal(dropField(partial, 'status'), undefined)
  assert.deepEqual(dropField({ action: 'insert', values: { status: null } }, 'status'), {
    action: 'insert',
    values: {},
  })
})

test('Merge removes only stale undo frames. Redo cannot reintroduce the old optimistic key', () => {
  const old: Change = { action: 'update', original: ['k', 1, 'before', null], values: { name: 'pending' } }
  const other: Change = { action: 'insert', values: { name: 'another' } }
  const rebased: Change = { ...old, original: ['k', 1, 'db', null] }
  const state: History = { edits: { 0: old, [-1]: other }, undo: [{}, { 0: old }], redo: [{ 0: old }] }
  const merged = replaceBaseline(state, 0, rebased)
  assert.equal(merged.edits[0], rebased)
  assert.equal(merged.edits[-1], other)
  assert.deepEqual(merged.redo, [])
  const previous = stepEdits(merged, 'undo')!
  assert.deepEqual(previous.edits, { [-1]: other })
  assert.equal(stepEdits(previous, 'redo')!.edits[0], rebased)
  assert.deepEqual(stepEdits(previous, 'undo')!.edits, {})
  const discarded = replaceBaseline(state, 0)
  assert.deepEqual(discarded.edits, { [-1]: other })
  assert.deepEqual(stepEdits(discarded, 'undo')!.edits, {})
})
