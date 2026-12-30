import { compareDecimals, decimalKey } from '../../src/shared/decimal'
import { rowLinks, resultOrigin } from '../../src/shared/sql/joins'
import { parseTsv, planPaste, type PasteOptions } from '../../src/ui/grid/edit/gridPaste'
import test from 'node:test'
import assert from 'node:assert/strict'
import type { Column, Table, Field } from '../../src/shared/model'
import {
  rowRange,
  removeRows,
  updateRows,
  stepEdits,
  nextEdits,
  type History,
  type Edits,
} from '../../src/ui/grid/edit/gridEdits'
const field: Column = {
  name: 'status',
  type: 'text',
  pk: false,
  auto: false,
  generated: false,
  default: null,
  nullable: true,
}

test('Range selection follows visible order, including draft inserts and reversed selection', () => {
  const order = [-2, -1, 0, 1, 2, 3, 4]
  assert.deepEqual(rowRange(order, 2, -1), [-1, 0, 1, 2])
  assert.deepEqual(rowRange(order, 0, 2), [0, 1, 2])
  assert.deepEqual(rowRange(order, undefined, 1), [1])
})
test('One bulk update or delete is one undo step, retains original rows and does not lose other staged cells', () => {
  const rows = [
    [1, 'old'],
    [2, null],
    [3, 'new'],
  ]
  const edits: Edits = {
    0: { action: 'update', original: rows[0], values: { id: '12', status: 'other' } },
    [-1]: { action: 'insert', values: { id: 4 } },
  }
  const changed = updateRows(rows, edits, [-1, 0, 1, 2], field, 1, 'new')
  assert.deepEqual(changed[0], { action: 'update', values: { id: '12', status: 'new' }, original: rows[0] })
  assert.equal(changed[1].original, rows[1])
  assert.equal(changed[2], undefined)
  assert.deepEqual(changed[-1].values, { id: 4, status: 'new' })
  const start: History = { edits }
  const first = nextEdits(start, changed)!
  const second = nextEdits(first, removeRows(rows, changed, [-1, 0, 2]))!
  assert.equal(second.edits[-1], undefined)
  assert.equal(second.edits[0].action, 'delete')
  assert.equal(second.edits[1], changed[1])
  const prev = stepEdits(second, 'undo')!
  assert.equal(prev.edits, changed)
  assert.equal(stepEdits(prev, 'undo')!.edits, edits)
  assert.equal(stepEdits(prev, 'redo')!.edits, second.edits)
  const next = nextEdits(prev, {})!
  assert.equal(stepEdits(next, 'redo'), undefined)
  assert.deepEqual(updateRows(rows, changed, [0, 1], field, 1, 'old')[0].values, { id: '12' })
  assert.equal(updateRows(rows, changed, [1], field, 1, null)[1], undefined)
  assert.equal(edits[0].values.status, 'other')
})
test('Multi-row editing rejects unsafe fields and oversized change sets before editing', () => {
  for (const patch of [
    { auto: true },
    { generated: true },
    { pk: true },
    { type: 'BLOB' },
    { nullable: false },
  ]) {
    assert.throws(() => updateRows([[1, null]], {}, [0], { ...field, ...patch }, 1, null))
  }
  const rows = Array.from({ length: 1001 }, (_, i) => [i])
  assert.throws(() =>
    nextEdits(
      { edits: {} },
      removeRows(
        rows,
        {},
        rows.map((row) => row[0]),
      ),
    ),
  )
})

test('Exact decimal keys and ordering cover BIGINT, negative values, leading zeroes and scientific notation', () => {
  const increasing = [
    '-3E92',
    '-9010000000000000000.000000000000000012',
    '-9010000000000000000.000000000000000011',
    '-.2',
    '-1e-124',
    '0',
    '1e-124',
    '1.000000000000000000000001',
    '1.00000000000000000000001',
    '9007199254740992',
    '9007199254740993',
    '11e93',
  ]
  increasing.forEach((n, i) => {
    assert.equal(compareDecimals(n, n), 0)
    increasing.slice(i + 1).forEach((m) => {
      assert.ok(compareDecimals(n, m)! < 0)
      assert.ok(compareDecimals(m, n)! > 0)
      assert.notEqual(decimalKey(n), decimalKey(m))
    })
  })
  for (const [n, m] of [
    ['-.0', '+00.000'],
    ['0002.500e+2', '250.'],
    ['-.0100e1', '-0.100'],
    ['1e-23', '0.00000000000000000000001'],
  ]) {
    assert.equal(compareDecimals(n, m), 0)
    assert.equal(decimalKey(n), decimalKey(m))
  }
  assert.equal(compareDecimals('abc', '0'), undefined)
})

test('Record navigation binds the full foreign key in both directions without falling back to one column', () => {
  const parent: Table = {
    kind: 'table',
    name: 'users',
    columns: ['org', 'id'].map((name) => ({ ...field, name, pk: true })),
    indexes: [],
    refs: [],
  }
  const child: Table = {
    kind: 'table',
    name: 'events',
    columns: ['actor', 'team', 'approver'].map((name) => ({ ...field, name })),
    indexes: [],
    refs: [
      { column: 'team', table: 'users', target: 'org', name: 'by_actor' },
      { column: 'actor', table: 'users', target: 'id', name: 'by_actor' },
      { column: 'team', table: 'users', target: 'org', name: 'by_approver' },
      { column: 'approver', table: 'users', target: 'id', name: 'by_approver' },
    ],
  }
  const tables = [parent, child]
  const forward = rowLinks(tables, child, 'actor', ["o'k", '007', 'abc'])
  assert.deepEqual(forward, [
    {
      table: 'users',
      reverse: false,
      constraint: 'by_actor',
      filters: [
        { column: 'org', op: 'eq', value: '007' },
        { column: 'id', op: 'eq', value: "o'k" },
      ],
    },
  ])
  const reverse = rowLinks(tables, parent, 'org', ['007', 0])
  assert.equal(reverse.length, 2)
  assert.ok(reverse.every((r) => r.reverse && r.table === 'events' && r.filters[1].value === '0'))
  assert.deepEqual(
    reverse.map((r) => r.filters[1].column),
    ['actor', 'approver'],
  )
  assert.deepEqual(rowLinks(tables, child, 'actor', ['x', null, 'a']), [])
  assert.deepEqual(rowLinks(tables, child, 'actor', ['x', 'a'.repeat(8193), 'a']), [])
  child.columns[1].type = 'BLOB'
  assert.deepEqual(rowLinks(tables, parent, 'org', ['007', 0]), [])
})

test('Tabular paste preserves quoted multiline cells, trailing blanks and literal NULL while bounding input', () => {
  assert.deepEqual(parseTsv('张三\t"一行\n二行""a"""\r\n00001\t"含\t制表"\r\n'), [
    ['张三', '一行\n二行"a"'],
    ['00001', '含\t制表'],
  ])
  assert.deepEqual(parseTsv('前\t\t\n\t\tNULL\n'), [
    ['前', '', ''],
    ['', '', 'NULL'],
  ])
  assert.deepEqual(parseTsv('a\n\nb\n'), [['a'], [''], ['b']])
  assert.deepEqual(parseTsv('\n'), [['']])
  assert.throws(() => parseTsv('a\tb\nc'), /第 2 行/)
  assert.throws(() => parseTsv('"unclosed\nxyz'), /引号/)
  assert.throws(() => parseTsv('x\n'.repeat(1001)), /1,000/)
  assert.throws(() => parseTsv('a'.repeat(2_000_001)), /拆分/)
})
const sheet: Table = {
  kind: 'table',
  name: 'data',
  refs: [],
  indexes: [],
  columns: [
    { ...field, name: 'id', type: 'INTEGER', pk: true, auto: true, nullable: false },
    { ...field, name: 'code', nullable: false },
    { ...field, name: 'remark' },
    { ...field, name: 'amount', type: 'numeric' },
    { ...field, name: 'computed', generated: true },
  ],
}
const update: PasteOptions = {
  mode: 'update',
  columns: [0, 1, 3, 4],
  start: 1,
  indices: [2, 0],
  empty: 'skip',
  exact: true,
}
test('A paste is a single undoable edit in displayed row/column order with explicit blank semantics', () => {
  const original = [
    [1, 'abc', 'first', 32],
    [2, 'def', 'unchanged', 12],
    [3, 'ghi', 'third', 5],
  ]
  const edits: Edits = {
    0: { action: 'update', original: original[0], values: { remark: 'prior', amount: '31' } },
  }
  const data = parseTsv('000007\t9007199254740993.00001\n\t32\n')
  const result = planPaste(sheet, original, edits, data, update)
  assert.equal(result.count, 2)
  assert.equal(result.changed, 3)
  assert.deepEqual(result.next[2].values, { code: '000007', amount: '9007199254740993.00001' })
  assert.deepEqual(result.next[0].values, { remark: 'prior' })
  assert.deepEqual(result.sample[0].before, ['ghi', 5])
  assert.deepEqual(result.sample[1].after, ['abc', '32'])
  assert.equal(result.next[1], undefined)
  assert.equal(stepEdits(nextEdits({ edits }, result.next)!, 'undo')?.edits, edits)
  assert.equal(edits[0].values.amount, '31')
  const blank = [
    ['', ''],
    ['', ''],
  ]
  assert.equal(
    planPaste(sheet, original, {}, blank, { ...update, columns: [1, 2], empty: 'text' }).next[0].values.code,
    '',
  )
  assert.equal(
    planPaste(
      sheet,
      original,
      {},
      [
        ['a', ''],
        ['b', ''],
      ],
      { ...update, columns: [1, 2], empty: 'null' },
    ).next[2].values.remark,
    null,
  )
  assert.throws(() => planPaste(sheet, original, edits, blank, { ...update, empty: 'null' }), /不允许 NULL/)
  assert.throws(
    () =>
      planPaste(
        sheet,
        original,
        edits,
        [
          ['x', '8'],
          ['y', 'bad'],
        ],
        update,
      ),
    /第 2 行/,
  )
  assert.deepEqual(planPaste(sheet, original, edits, data, { ...update, selectedWidth: 2 }), result)
  for (const selectedWidth of [1, 3])
    assert.throws(() => planPaste(sheet, original, edits, data, { ...update, selectedWidth }), /选区宽度/)
  assert.throws(() => planPaste(sheet, original, edits, data, { ...update, indices: [0] }), /数量一致/)
  assert.throws(() => planPaste(sheet, original, edits, data, { ...update, start: 0 }), /不允许/)
  assert.throws(() => planPaste(sheet, original, edits, data, { ...update, start: 3 }), /不允许/)
  assert.throws(() => planPaste(sheet, original, edits, data, { ...update, start: 4 }), /可见列不足/)
  assert.throws(
    () =>
      planPaste(
        sheet,
        original,
        { 2: { action: 'delete', original: original[2], values: {} } },
        data,
        update,
      ),
    /已删除/,
  )
})
test('Paste can append rows on an empty table with no overwrites and checks mandatory fields', () => {
  const edits: Edits = { [-1]: { action: 'insert', values: { code: 'old' } } }
  const opts: PasteOptions = { ...update, indices: [], mode: 'insert' }
  const data = parseTsv('00001\t15\n00002\t\n')
  const result = planPaste(sheet, [], edits, data, opts)
  assert.equal(result.next[-1], edits[-1])
  assert.deepEqual(result.next[-3], { action: 'insert', values: { code: '00001', amount: '15' } })
  assert.deepEqual(result.next[-2], { action: 'insert', values: { code: '00002' } })
  assert.throws(() => planPaste(sheet, [], edits, [['', '900']], opts), /缺少必填字段/)
  const many = Array.from({ length: 1000 }, () => data[0])
  assert.throws(() => planPaste(sheet, [], edits, many, opts), /超过 1,000/)
  assert.deepEqual(planPaste(sheet, [], {}, many, opts).count, 1000)
})
test('Origin shortcuts never use output labels for keys and guard compound key completeness', () => {
  const t: Table = {
    name: 'pairs',
    kind: 'table',
    indexes: [],
    refs: [],
    columns: ['account', 'region', 'value'].map((name) => ({ ...field, name, pk: name !== 'value' })),
  }
  const f = (column: string, alias = 'a'): Field => ({
    origin: { table: 'pairs', column, alias },
    name: 'alias_' + column,
    type: 'text',
  })
  const fields = [f('value'), f('account'), f('region')]
  const values = ['abc', '00067', 'Asia']
  const read = (fs: Field[], row: (string | null)[] = values) => resultOrigin([t], fs, row, 0)!
  assert.deepEqual(
    read(fields).primary.map((v) => v.value),
    ['00067', 'Asia'],
  )
  assert.deepEqual(read(fields.slice(0, 2)).primary, [])
  assert.deepEqual(read([fields[0], { name: 'account', type: 'text' }, f('region')]).primary, [])
  assert.deepEqual(read([...fields, f('account')]).primary, [])
  assert.deepEqual(read([...fields, f('region', 'b')]).primary, read(fields).primary)
  assert.deepEqual(read(fields, ['abc', '123', null]).primary, [])
  assert.deepEqual(read([fields[0], { ...fields[1], binary: true }, fields[2]]).primary, [])
  assert.equal(resultOrigin([t], [{ type: 'int', name: 'account' }], [7], 0), undefined)
})
