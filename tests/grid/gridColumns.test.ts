import test from 'node:test'
import assert from 'node:assert/strict'
import type { Field } from '../../src/shared/model'
import { filterCells } from '../../src/ui/grid/gridLogic'
import {
  gridRange,
  gutter,
  localFilterFields,
  matchingColumns,
  restoreLayout,
  saveLayout,
  visibleColumns,
} from '../../src/ui/grid/gridColumns'

const field = (name: string, type = 'integer', comment?: string) => ({ name, type, comment })
const columns = [field('id'), field('key'), field('客户', 'TEXT', '联系 Email'), field('total')]

test('Column search preserves original positions, and ranks exact names before prefixes and metadata', () => {
  const fields = [
    field('by_id'),
    field('id_alt'),
    field('sum', 'uuid'),
    field('ID'),
    field('x', 'TEXT', 'ID'),
  ]
  assert.deepEqual(matchingColumns(fields, ' iD '), [0, 1, 2, 3, 4])
  assert.deepEqual(matchingColumns(fields, ' iD ', true), [3, 1, 0, 2, 4])
  assert.deepEqual(matchingColumns(fields, '_'), [0, 1])
  assert.deepEqual(matchingColumns(columns, 'email'), [2])
  assert.deepEqual(matchingColumns(columns, '客户'), [2])
  assert.deepEqual(matchingColumns(columns, 'teXt'), [2])
  assert.deepEqual(matchingColumns(columns, ' '), [0, 1, 2, 3])
  assert.deepEqual(matchingColumns(columns, '#4'), [3])
  assert.deepEqual(matchingColumns(columns, '#5'), [])
  assert.deepEqual(matchingColumns(columns, '#0'), [])
  assert.deepEqual(matchingColumns([field('#2'), field('id')], '#2', true), [1, 0])
  assert.deepEqual(matchingColumns([field('a%b'), field('ab')], '%'), [0])
})

test('Local filters distinguish duplicate and blank aliases without changing the original output', () => {
  assert.equal(localFilterFields(columns), columns)
  const fields: Field[] = ['x', 'x', '#2 · x', '', ''].map((n) => field(n))
  const labels = localFilterFields(fields)
  assert.equal(new Set(labels.map((c) => c.name)).size, fields.length)
  assert.equal(labels[1].name, '#2 · x')
  const data = [
    [1, 72, 0, null, 7],
    [72, 90, 72, 1, null],
  ]
  assert.deepEqual(filterCells(data, labels, '', [{ column: labels[1].name, op: 'eq', value: '72' }]), [
    data[0],
  ])
  assert.deepEqual(filterCells(data, labels, '', [{ column: labels[4].name, op: 'isnull', value: '' }]), [
    data[1],
  ])
  assert.deepEqual(
    fields.map((c) => c.name),
    ['x', 'x', '#2 · x', '', ''],
  )
})

test('Column layout follows names through schema changes and reveals the requested field', () => {
  const layout = {
    pinned: 2,
    hidden: new Set([1, 3]),
    widths: new Map([
      [1, 89],
      [2, 172],
    ]),
  }
  const saved = saveLayout(columns, layout)
  assert.deepEqual(restoreLayout(columns, saved), layout)
  const reordered = [columns[2], field('added'), columns[1]]
  assert.deepEqual(restoreLayout(reordered, saved), {
    pinned: 0,
    hidden: new Set([2]),
    widths: new Map([
      [0, 172],
      [2, 89],
    ]),
  })
  assert.equal(restoreLayout(reordered, saved, 'key').hidden.size, 0)
  assert.deepEqual(restoreLayout([columns[1]], saved), {
    pinned: undefined,
    hidden: new Set(),
    widths: new Map([[0, 89]]),
  })
  assert.equal(restoreLayout(columns, { ...saved, pinned: 'key' }).pinned, undefined)
  assert.equal(restoreLayout(columns, saved).hidden.size, 2)
})

test('Pinned and hidden columns use visual order while edits continue to use physical indexes', () => {
  const layout = { pinned: 2, hidden: new Set([1]), widths: new Map([[2, 600]]) }
  const visible = visibleColumns(columns, layout, gutter + 300)
  assert.deepEqual(
    visible.map((f) => f.i),
    [2, 0, 3],
  )
  assert.equal(visible[0].width, 150)
  assert.equal(visibleColumns(columns, layout, 1800)[0].width, 600)
  assert.equal(visibleColumns(columns, layout, 0)[0].width, 55)
  assert.equal(visibleColumns(columns, { ...layout, hidden: new Set([0, 1, 3]) }, 200)[0].width, 600)
  assert.equal(layout.widths.get(2), 600)
  assert.equal('width' in columns[2], false)
})

test('Virtual ranges retain offscreen edits and the pinned column, once each and in visual order', () => {
  const range = { startIndex: 12, endIndex: 14, count: 90, overscan: 1, lanes: 1 }
  const normal = [11, 12, 13, 14, 15]
  assert.deepEqual(gridRange(-1)(range), normal)
  assert.deepEqual(gridRange(11)(range), normal)
  assert.deepEqual(gridRange(4, true)(range), [0, 4, ...normal])
  assert.deepEqual(gridRange(0, true)(range), [0, ...normal])
  assert.deepEqual(gridRange(89, true)(range), [0, ...normal, 89])
  assert.deepEqual(gridRange(90, true)(range), [0, ...normal])
  assert.deepEqual(gridRange(0, true)({ ...range, startIndex: 0, endIndex: 0, count: 1 }), [0])
})
