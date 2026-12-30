import test from 'node:test'
import assert from 'node:assert/strict'
import type { Cell, Column, Table } from '../../src/shared/model'
import { changeSql } from '../../src/shared/sql/statements'
import { keyLabel, pageFilterRows, pageValues, type PageFilters } from '../../src/ui/grid/tools/pageFilter'
import { findCells, findScope, matchExcerpt, type FindOptions } from '../../src/ui/grid/tools/pageSearch'
import {
  changedSpan,
  cellDifferences,
  differentFields,
  pairFor,
  sameValue,
  transposeTsv,
  valueAt,
} from '../../src/ui/grid/tools/gridCompare'
import type { Block, GridField, GridRow } from '../../src/ui/grid/gridSelection'
import { cloneEntries, planClones, CloneError, type CloneInputs } from '../../src/ui/grid/edit/rowClone'
import { nextEdits, stepEdits, type Edits } from '../../src/ui/grid/edit/gridEdits'

const field = (i: number, name = 'x', type = 'TEXT'): GridField => ({ i, name, type })
const row = (index: number, ...cells: Cell[]): GridRow => ({ index, cells })
const finish = <T>(work: Generator<void, T>) => {
  let step = work.next()
  while (!step.done) step = work.next()
  return step.value
}
const options: FindOptions = { mode: 'text', text: 'leaf', sensitive: false, exact: false, scope: 'page' }
const column = (name: string, info: Partial<Column> = {}): Column => ({
  name,
  type: 'TEXT',
  pk: false,
  auto: false,
  nullable: true,
  generated: false,
  default: null,
  ...info,
})
const table = (...columns: Column[]): Table => ({
  columns,
  kind: 'table',
  name: 'demo',
  refs: [],
  indexes: [],
})

test('Page search indexes physical columns in pinned display order, including literal metacharacters', () => {
  const fields = [field(2), field(0), field(3, 'preview', 'BLOB')]
  const rows = [row(4, 'LEAF', 'hidden leaf', 'leaflet', 'leaf'), row(2, 'Leaf', '', '[*](x).${2}😀', 'Leaf')]
  const find = (overrides: Partial<FindOptions>, selection?: Block) =>
    finish(findCells({ rows, fields }, { ...options, ...overrides }, findScope(selection)))
  assert.deepEqual(find({}).positions, [0, 1, 4])
  assert.deepEqual([...find({}).mask], [1, 1, 0, 0, 1, 0])
  assert.deepEqual(find({ exact: true }).positions, [1, 4])
  assert.deepEqual(find({ sensitive: true }).positions, [0])
  assert.deepEqual(find({ text: '[*](X).${2}😀' }).positions, [3])
  assert.deepEqual(find({ scope: 0 }).positions, [1, 4])
  assert.deepEqual(find({ scope: 1 }).positions, [])
  assert.deepEqual(find({ scope: 'selection' }, { rows: [rows[1]], fields: [fields[1]] }).positions, [4])
  assert.deepEqual(find({ scope: 'selection' }).positions, [])
})

test('DEFAULT, SQL NULL, blank and textual markers are four separate categories', () => {
  const fields = [field(1, 'b'), field(0, 'a')]
  const inserted: GridRow = {
    index: -1,
    cells: [null, null],
    change: { action: 'insert', values: { a: null } },
  }
  const rows = [inserted, row(0, 'NULL', 'DEFAULT'), row(1, '', ' ')]
  const search = (mode: FindOptions['mode'], text = '') =>
    finish(findCells({ fields, rows }, { ...options, mode, text })).positions
  assert.deepEqual(search('default'), [0])
  assert.deepEqual(search('null'), [1])
  assert.deepEqual(search('blank'), [5])
  assert.deepEqual(search('text', ' '), [4])
  assert.deepEqual(search('text', 'null'), [3])
  assert.deepEqual(search('text', 'default'), [2])
  assert.deepEqual(search('text', ''), [])
  const a = valueAt(inserted, fields[1])
  assert.equal(sameValue(a, valueAt(inserted, fields[0])), false)
  assert.equal(sameValue(a, valueAt(rows[1], fields[1])), false)
  assert.equal(sameValue(a, valueAt(row(3, null), fields[1])), true)
  assert.equal(sameValue(valueAt(row(0, 1), fields[1]), valueAt(row(1, '1'), fields[1])), false)
})

test('Search and difference scans yield on a 1,000 × 512 page, without confusing virtual offsets', () => {
  const fields = Array.from({ length: 512 }, (_, j) => field(j))
  const rows = Array.from({ length: 1000 }, (_, i) => row(i, ...Array<string>(512).fill('no')))
  rows.at(-1)!.cells[511] = 'leaf'
  const search = findCells({ fields, rows }, options)
  assert.equal(search.next().done, false)
  const result = finish(search)
  assert.deepEqual(result.positions, [511999])
  assert.equal(result.mask[511999], 1)
  const diff = differentFields({ fields, rows })
  assert.equal(diff.next().done, false)
  assert.deepEqual([...finish(diff)], [511])
})

test('Comparison pairs honor rectangular display order, nonadjacent marks, duplicate labels and single-row results', () => {
  const fields = [field(2), field(0)]
  const rows = [row(2), row(0), row(3)]
  const page = { fields, rows }
  const a = { field: fields[1], row: rows[0] }
  const b = { field: fields[1], row: rows[2] }
  assert.deepEqual(pairFor(page, a, undefined, [a.row, b.row]), [a, b])
  assert.deepEqual(pairFor(page, b, { rows: [a.row, b.row], fields: [a.field] }), [a, b])
  assert.deepEqual(pairFor({ rows: [a.row], fields }, a), [a, { ...a, field: fields[0] }])
  assert.equal(pairFor({ rows: [a.row], fields: [a.field] }), undefined)
})

test('Changed spans do not split Unicode surrogate pairs, including insertion points and matching low halves', () => {
  for (const [a, b, left, right] of [
    ['abc🎉x', 'abc🎁x', '🎉', '🎁'],
    ['a😀z', 'a🈀z', '😀', '🈀'],
    ['1234', '12X34', '', 'X'],
    ['', '中文', '', '中文'],
    ['🙂🙂', '🙂', '🙂', ''],
    ['aa\r\n', 'aa\n', '\r', ''],
  ]) {
    const { start, tail } = changedSpan(a, b)
    assert.equal(a.slice(start, a.length - tail), left)
    assert.equal(b.slice(start, b.length - tail), right)
  }
})

test('Transposed output preserves duplicate labels, quotes and draft ordinals. Binary previews are never equal', () => {
  const fields = [field(1, 'a'), field(0, 'a'), { ...field(2), binary: true }]
  const rows = [row(2, 'same', 'tab\tx', 'abc'), row(4, 'same', 'y\nz', 'def')]
  assert.equal(sameValue(valueAt(rows[0], fields[2]), valueAt(rows[1], fields[2])), undefined)
  assert.deepEqual([...finish(differentFields({ fields, rows }))], [1])
  const draft: GridRow = { index: -3, cells: [null, null], change: { action: 'insert', values: { a: null } } }
  assert.equal(
    transposeTsv({ fields: fields.slice(0, 2), rows: [...rows, draft] }, 100),
    '字段\t103\t105\t+3\na\t"tab\tx"\t"y\nz"\tNULL\na\tsame\tsame\tNULL',
  )
})

test('Clone batches stage independent inserts, omit server-owned fields, retain raw values, undo as one unit', () => {
  const t = table(
    column('id', { auto: true, pk: true, type: 'BIGINT' }),
    column('code'),
    column('amt', { type: 'DECIMAL(38,12)' }),
    column('enabled', { type: 'BOOLEAN' }),
    column('computed', { generated: true }),
    column('payload', { type: 'BLOB' }),
    column('__proto__'),
    column('empty'),
    column('notes'),
    column('nullable'),
  )
  const amt = '123456789123456789.123456789120'
  const r1 = row(2, '9007199254740993', '0003', amt, true, 'ignore', 'preview', 'special', '', 'x\r\ny', null)
  const r2 = row(4, '9007199254740994', '0004', amt, false, 'ignore', 'preview', 'special2', '', '', null)
  const edits: Edits = {
    [-2]: { action: 'insert', values: { code: 'old' } },
    2: { action: 'update', values: { code: '0003' } },
  }
  const inputs: CloneInputs = new Map([[r2.index, new Map([[1, { mode: 'value', text: '0005' }]])]])
  const { first, next } = planClones(t, 'postgres', [r1, r2], [r1, r2], edits, inputs)
  assert.equal(first, -4)
  assert.equal(next[first].action, 'insert')
  assert.equal(next[first].original, undefined)
  assert.deepEqual(next[first].values, {
    code: '0003',
    amt,
    enabled: true,
    ['__proto__']: 'special',
    empty: '',
    notes: 'x\r\ny',
    nullable: null,
  })
  assert.equal(next[first + 1].values.code, '0005')
  assert.equal(r2.cells[1], '0004')
  for (const engine of ['postgres', 'mysql', 'mariadb', 'sqlserver', 'sqlite'] as const) {
    const sql = changeSql(engine, t, next[first], true).sql
    assert.match(sql, /^INSERT INTO/)
    assert.doesNotMatch(sql, /computed|payload|"id"|preview/)
  }
  const applied = nextEdits({ edits }, next)!
  assert.deepEqual(stepEdits(applied, 'undo')!.edits, edits)
  assert.deepEqual(stepEdits(stepEdits(applied, 'undo')!, 'redo')!.edits, next)
})

test('Clone inputs distinguish server defaults, explicit NULL and blank, even when cloning another draft', () => {
  const t = table(
    column('id', { pk: true, default: 'newid()' }),
    column('x'),
    column('b'),
    column('k', { default: '5' }),
  )
  const r: GridRow = {
    ...row(-1, null, null, '', null),
    change: { action: 'insert', values: { x: null, b: '' } },
  }
  const data = cloneEntries(t, r)
  assert.deepEqual(
    data.map((c) => c.mode),
    ['default', 'null', 'value', 'default'],
  )
  const result = planClones(t, 'sqlite', [r], [r], { [-1]: r.change! }, new Map())
  assert.deepEqual(result.next[-2].values, { x: null, b: '' })
  assert.equal(result.next[-1], r.change)
})

test('Manual and compound keys must be new. No partial state on last-record failure, limit or deleted source', () => {
  const t = table(column('p', { type: 'BIGINT', pk: true, nullable: false }), column('code'))
  const a = row(0, '9007199254740993', 'a'),
    b = row(1, '3', 'b')
  assert.deepEqual(cloneEntries(t, a)[0], { mode: 'value', text: '' })
  assert.throws(() => planClones(t, 'sqlite', [a, b], [a], {}, new Map()), /请填写/)
  const values = (x: string, y: string): CloneInputs =>
    new Map([
      [0, new Map([[0, { mode: 'value', text: x }]])],
      [1, new Map([[0, { mode: 'value', text: y }]])],
    ])
  const plan = (x: string, y: string) => planClones(t, 'sqlite', [a, b], [a, b], {}, values(x, y))
  assert.throws(() => plan('03', '5'), /主键/)
  assert.throws(
    () => plan('04', '4'),
    (e) => e instanceof CloneError && e.source === 1,
  )
  assert.equal(plan('9007199254740992', '4').next[-2].values.p, '9007199254740992')
  assert.throws(
    () => planClones(t, 'sqlite', [a], [{ ...a, change: { action: 'delete', values: {} } }], {}, new Map()),
    /无法克隆/,
  )
  assert.throws(() => planClones(t, 'sqlite', [a], Array(1001).fill(a), {}, new Map()), /1,000/)
  const composite = table(column('a', { pk: true }), column('b', { pk: true }))
  const c = row(0, 'z', '01')
  assert.throws(() => planClones(composite, 'sqlite', [c], [c], {}, new Map()), /主键/)
  const valid = planClones(
    composite,
    'sqlite',
    [c],
    [c],
    {},
    new Map([[0, new Map([[1, { mode: 'value', text: '1' }]])]]),
  )
  assert.deepEqual(valid.next[-1].values, { a: 'z', b: '1' })
  assert.throws(
    () =>
      planClones(
        table(column('v', { type: 'BYTEA', nullable: false })),
        'postgres',
        [],
        [row(0, 'size')],
        {},
        new Map(),
      ),
    /二进制/,
  )
})

test('Column filters intersect by physical id, keep original row ids and expose zero-count selections', () => {
  const fields = [field(0), field(1)]
  const rows = [row(8, 'B', 2), row(7, 'A', 1), row(1, 'B', 1), row(3, 'B', '1')]
  const rules: PageFilters = new Map()
  assert.equal(pageFilterRows(rows, fields, rules), rows)
  rules.set(0, new Set(['B']))
  rules.set(1, new Set([1, 3]))
  assert.deepEqual(pageFilterRows(rows, fields, rules), [rows[2]])
  const labels = (i: number) => pageValues(rows, fields, rules, i).map((x) => [x.key, x.count])
  assert.deepEqual(labels(0), [
    ['A', 1],
    ['B', 1],
  ])
  assert.deepEqual(labels(1), [
    [2, 1],
    [1, 1],
    ['1', 1],
    [3, 0],
  ])
  rules.set(1, new Set([1, 2]))
  assert.deepEqual(
    pageFilterRows(rows, fields, rules).map((r) => r.index),
    [8, 1],
  )
})
test('Local filtering keeps blank, literal NULL/DEFAULT, typed numbers, booleans and staged defaults distinct', () => {
  const fields = [field(0)]
  const keys = [null, 'NULL', 'DEFAULT', '', 0, '0', false, 'false', '空字符串', ' ']
  const rows = keys.map((v, i) => row(i, v))
  rows.push({ index: -1, cells: [null], change: { action: 'insert', values: {} } })
  assert.equal(new Set([...keys, undefined].map(keyLabel)).size, rows.length)
  for (const [n, v] of [...keys, undefined].entries()) {
    const rules: PageFilters = new Map([[0, new Set([v])]])
    assert.deepEqual(pageFilterRows(rows, fields, rules), [rows[n]])
  }
})

test('Multi-change alignment round-trips both sides, including long unchanged lines and surrogate pairs', () => {
  const verify = (a: string, b: string) => {
    const spans = cellDifferences(a, b)
    let l = 0,
      r = 0
    assert.ok(spans.length <= 128)
    assert.equal(spans.length === 0, a === b)
    for (const [[u, v], [x, y]] of spans) {
      assert.ok(l <= u && u <= v && v <= a.length && r <= x && x <= y && y <= b.length)
      assert.equal(a.slice(l, u), b.slice(r, x))
      assert.notEqual(a.slice(u, v), b.slice(x, y))
      assert.doesNotMatch(a.slice(u, v), /[\ud800-\udfff]/u)
      assert.doesNotMatch(b.slice(x, y), /[\ud800-\udfff]/u)
      l = v
      r = y
    }
    assert.equal(a.slice(l), b.slice(r))
    return spans
  }
  assert.equal(verify('A 🎉 Foo 100\nTest', 'B 🎁 Foo 200\nTest').length, 3)
  const mid = '快'.repeat(170000)
  assert.equal(verify('1\n' + mid + '\n3', '2\n' + mid + '\n4').length, 2)
  verify('😀'.repeat(250), '🙃'.repeat(180))
  verify('apples'.repeat(1500), 'pears')
  verify('aaa\n'.repeat(1500), 'bbb\n'.repeat(1500))
  let seed = 97
  const next = () => (seed = (seed * 48271) % 2147483647)
  const rand = () =>
    Array.from({ length: next() % 47 }, () => ['a', 'b', '\n', '🌞', '🎊', '😃'][next() % 6]).join('')
  for (let i = 0; i < 400; i++) verify(rand(), rand())
})

test('Find excerpts show a bounded window, preserve the raw case and avoid split emojis at the edges', () => {
  const s = '🙂'.repeat(400) + '\r\nLine.LeAf' + '🎉'.repeat(140)
  const v = matchExcerpt(s, { ...options, text: '.leaf' })!
  assert.match(v.prefix, /↵Line$/)
  assert.equal(v.hit, '.LeAf')
  assert.ok(v.suffix.length <= 65 && v.prefix.length <= 37)
  assert.doesNotMatch(v.prefix + v.suffix, /[\ud800-\udfff]/u)
  assert.equal(matchExcerpt(s, { ...options, sensitive: true }), undefined)
})
