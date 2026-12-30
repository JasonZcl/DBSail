import test from 'node:test'
import assert from 'node:assert/strict'
import { formatJson } from '../../src/shared/jsonText'
import type { Cell, Engine } from '../../src/shared/model'
import { parseTsv } from '../../src/ui/grid/edit/gridPaste'
import { valueMatches } from '../../src/ui/grid/tools/valueSearch'
import {
  blockJson,
  blockTsv,
  cellRange,
  isDefault,
  statEntries,
  statsTsv,
  summarizeBlock,
  type Block,
  type GridField,
  type GridRow,
} from '../../src/ui/grid/gridSelection'

const field = (i: number, name: string, type = 'TEXT'): GridField => ({ i, name, type })
const row = (index: number, ...cells: Cell[]): GridRow => ({ index, cells })
const summarize = (block: Block, engine: Engine = 'sqlite') => {
  const generator = summarizeBlock(block, engine)
  let step = generator.next()
  while (!step.done) step = generator.next()
  return step.value
}

test('Value search uses literal, non-overlapping offsets and can seek beyond a long repeated prefix', () => {
  const found = valueMatches('内.[1]🎉'.repeat(2000), '[1]')
  assert.equal(found.count, 2000)
  for (const i of [0, 255, 256, 257, 1999]) assert.equal(found.position(i), i * 7 + 2)
  for (const invalid of [-1, 2000, 0.5]) assert.equal(found.position(invalid), -1)
  assert.equal(valueMatches('aaaaa', 'aa').count, 2)
  assert.equal(valueMatches('abc', '').count, 0)
  assert.equal(valueMatches('Foo', 'foo').count, 0)
})

test('Rectangles follow visual order in both directions, including negative row ids and pinned columns', () => {
  const rows = [row(-2), row(-1), row(3), row(0)]
  const fields = [field(3, 'a'), field(0, 'b'), field(2, 'c'), field(4, 'd')]
  for (const [a, b] of [
    [
      { i: -1, j: 3 },
      { i: 0, j: 2 },
    ],
    [
      { i: 0, j: 2 },
      { i: -1, j: 3 },
    ],
  ]) {
    const range = cellRange(rows, fields, { ...b, from: a })!
    assert.deepEqual(
      range.fields.map((f) => f.i),
      [3, 0, 2],
    )
    assert.deepEqual(
      range.rows.map((r) => r.index),
      [-1, 3, 0],
    )
    assert.ok(range.contains(1, 0) && range.contains(3, 2) && range.contains(2, 1))
    assert.ok(!range.contains(0, 0) && !range.contains(2, 3))
  }
  const from = { i: 0, j: 0 }
  assert.equal(cellRange(rows, fields, { ...from, from }), undefined)
  const one = cellRange([row(0, 'chosen', 'other')], fields, { ...from, from, wholeColumn: true })!
  assert.equal(blockTsv(one), 'chosen')
  assert.deepEqual(one.fields, [fields[1]])
  assert.equal(cellRange(rows, fields, { i: -3, j: 0, from }), undefined)
  assert.equal(cellRange(rows, fields, { i: 0, j: 1, from }), undefined)
  assert.equal(cellRange(rows, fields, { j: 0, from }), undefined)
})

test('Rectangular copy preserves multiline cells, literal quotes, duplicate names and final blank rows', () => {
  const fields = [field(2, 'x'), field(0, 'x'), field(3, 'x_2')]
  const rows = [row(0, '"A"\tB', 'hidden', 'line\nbreak', null), row(1, '', 'private', false, 0)]
  const text = blockTsv({ rows, fields }, true)
  assert.deepEqual(parseTsv(text), [
    ['x', 'x', 'x_2'],
    ['line\nbreak', '"A"\tB', 'NULL'],
    ['false', '', '0'],
  ])
  assert.deepEqual(JSON.parse(blockJson({ rows, fields })), [
    { x: 'line\nbreak', x_2: '"A"\tB', x_2_2: null },
    { x: false, x_2: '', x_2_2: 0 },
  ])
  assert.deepEqual(parseTsv(blockTsv({ rows: [row(0, 'a'), row(1, '')], fields: [field(0, 'note')] })), [
    ['a'],
    [''],
  ])
  assert.equal(blockTsv({ rows: [row(0, 9)], fields: [field(0, 'a\t"b')] }, true), '"a\t""b"\n9')
})

test('Numeric selection statistics ignore text identifiers and retain exact decimals and signed BIGINTs', () => {
  const fields = [
    field(0, 'large', 'BIGINT'),
    field(1, 'price', 'DECIMAL(38,18)'),
    field(2, 'code'),
    field(3, 'n', ''),
  ]
  const rows = [
    row(0, '9007199254740993', '0.001', '001', 2),
    row(1, '-9007199254740992', '1e-3', '001', null),
  ]
  const stats = summarize({ fields, rows })
  assert.deepEqual(stats, {
    cells: 8,
    blanks: 1,
    binary: 0,
    defaults: 0,
    count: 7,
    numbers: 5,
    invalid: 0,
    distinct: 5,
    sum: '3.002',
    average: '0.6004',
    min: '-9007199254740992',
    max: '9007199254740993',
  })
  assert.match(statsTsv(stats), /合计\t3\.002\n平均值\t0\.6004/)
  assert.equal(summarize({ fields: [field(0, 'n', 'LONG')], rows: [row(0, '101')] }, 'questdb').sum, '101')
  assert.equal(summarize({ fields: [field(0, 'n', 'LONG')], rows: [row(0, '101')] }, 'oracle').sum, null)
})

test('Defaults, NULLs, empty text and binary previews never collapse into the same statistic', () => {
  const fields = [
    field(0, 'id', 'integer'),
    field(1, 'a'),
    field(2, 'b'),
    { ...field(3, 'bin'), binary: true },
  ]
  const draft: GridRow = {
    index: -1,
    cells: [null, null, '', '9'],
    change: { action: 'insert', values: { a: null, b: '', bin: '9' } },
  }
  const block = { fields, rows: [draft] }
  const stats = summarize(block)
  assert.equal(stats.defaults, 1)
  assert.ok(isDefault(draft, fields[0]) && !isDefault(draft, fields[1]))
  assert.equal(stats.blanks, 1)
  assert.equal(stats.binary, 1)
  assert.equal(stats.sum, null)
  assert.deepEqual(Object.fromEntries(statEntries(stats)), {
    单元格数: '4',
    非空数: '2',
    空值数: '1',
    DEFAULT: '1',
    二进制值: '1',
    数值个数: '0',
  })
  assert.equal(blockTsv(block), 'DEFAULT\tNULL\t""\t9')
  assert.deepEqual(JSON.parse(blockJson(block)), [{ a: null, b: '', bin: '9' }])
})

test('Invalid or oversized numeric tokens suppress the entire numeric result', () => {
  const result = summarize({
    fields: [field(0, 'n', 'NUMERIC')],
    rows: [row(0, 1), row(1, '1e99999999'), row(2, 'NaN'), row(3, 2)],
  })
  assert.equal(result.invalid, 2)
  assert.deepEqual([result.sum, result.average, result.min, result.max], [null, null, null, null])
  assert.doesNotMatch(statsTsv(result), /合计|平均值|最大值|最小值/)
})

test('Very large selections yield to the renderer and bound distinct memory without dropping cells', () => {
  const fields = Array.from({ length: 101 }, (_, i) => field(i, 'n' + i))
  const rows = Array.from({ length: 1000 }, (_, i) => row(i, ...fields.map((f) => 'v' + (f.i + i * 101))))
  const generator = summarizeBlock({ fields, rows }, 'sqlite')
  let step = generator.next()
  let steps = 0
  while (!step.done) {
    steps++
    step = generator.next()
  }
  assert.ok(steps > 90)
  assert.equal(step.value.count, 101000)
  assert.equal(step.value.distinct, undefined)
  assert.doesNotMatch(statsTsv(step.value), /去重数/)
})

test('JSON value display preserves member order, duplicate keys, escapes and exact numeric tokens', () => {
  const input = String.raw`{"x":"a\\\"[{,}]","2":{}, "2":[[],9007199254740993,1.000,-0,1E+09], "last":"\u0041"}`
  const pretty = formatJson(input)
  assert.match(pretty, /^\{\n  "x": /)
  assert.equal(pretty.replace(/\s+/g, ''), input.replace(/\s+/g, ''))
  assert.equal(formatJson(pretty), pretty)
  assert.equal(formatJson('{"x": invalid}'), '{"x": invalid}')
  assert.equal(formatJson(' '.repeat(65537) + '{}'), ' '.repeat(65537) + '{}')
})
