import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../../src/server/store'
import { validate } from '../../src/server/validation'
import type { HistoryEntry, Grid, Field, TemplateDraft } from '../../src/shared/model'
import { templateIssue } from '../../src/shared/sql/templates'
import { historyDefaults, historyResults } from '../../src/shared/sql/history'
import { DecimalTotal } from '../../src/shared/decimal'
import {
  alignResults,
  compareResults,
  differenceGrid,
  freezeResult,
  groupResult,
  uniqueNames,
} from '../../src/shared/sql/results'

const draft: TemplateDraft = {
  trigger: 'fetchById',
  sql: 'SELECT * FROM ${table} WHERE id = :id',
  name: '查单条记录',
}
const field = (name: string, type = 'TEXT'): Field => ({ name, type })
const grid = (fields: Field[], rows: Grid['rows']): Grid => ({ fields, rows, affected: 0, more: false })
const now = new Date(2026, 11, 29, 9).getTime()
const entry = (id: string, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id,
  time: now,
  sql: 'SELECT 1',
  name: 'Sales',
  profile: 'sales',
  duration: 3,
  count: 4,
  ...extra,
})

test('History uses local midnight, trailing windows, stable ranking and error text', () => {
  const list = [
    entry('recent'),
    entry('slow', { time: now - 3, duration: 180, error: 'Unknown column' }),
    entry('previous', { time: now - 86399999, count: 82 }),
    entry('old', { time: now - 8 * 86400000, profile: 'stage' }),
  ]
  const find = (extra: Partial<typeof historyDefaults>, query = '') =>
    historyResults(list, query, { ...historyDefaults, ...extra }, now).map((e) => e.id)
  assert.deepEqual(find({ sort: 'rows', range: 'week' }), ['previous', 'recent', 'slow'])
  assert.deepEqual(find({ range: 'today', sort: 'slowest' }), ['slow', 'recent'])
  assert.deepEqual(find({ duration: 100, outcome: 'failure' }, 'UNKNOWN'), ['slow'])
  assert.deepEqual(find({ profile: 'sales', outcome: 'success' }, 'select'), ['recent', 'previous'])
  assert.deepEqual(find({ range: 'month', profile: 'stage' }), ['old'])
  assert.equal(list[0].id, 'recent')
})
test('Deleting a filtered set preserves queries added during confirmation', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sail-log-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new Store(dir, join(dir, 'shared'), 'one')
  store.record([entry('before'), entry('keep')])
  const ids = store
    .history()
    .slice(0, 1)
    .map((h) => h.id)
  store.record([entry('new')])
  assert.deepEqual(
    store.removeHistory(ids).map((h) => h.id),
    ['new', 'keep'],
  )
  assert.equal(store.history().length, 2)
  assert.throws(() => validate('removeHistory', { ids: [] }))
  assert.throws(() => validate('removeHistory', { ids: Array(301).fill('x') }))
})
test('Personal templates are isolated per user, scoped per engine and protected from stale saves', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sail-templates-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const team = join(dir, 'team')
  const store = new Store(join(dir, 'a'), team, 'a')
  const other = new Store(join(dir, 'b'), team, 'b')
  const [item] = store.saveTemplate({ ...draft, engine: 'sqlite' })
  assert.equal(store.templates()[0].sql, draft.sql)
  assert.deepEqual(other.templates(), [])
  assert.deepEqual(store.library(), [])
  assert.throws(() => store.saveTemplate({ ...draft, trigger: 'FetchByID' }))
  assert.throws(() => other.deleteTemplate(item))
  assert.equal(store.saveTemplate({ ...draft, engine: 'postgres' }).length, 2)
  const [updated] = store.saveTemplate({ ...item, name: 'edited' })
  assert.ok(updated.updated > item.updated)
  assert.throws(() => store.saveTemplate(item))
  assert.throws(() => store.deleteTemplate(item))
  assert.equal(store.deleteTemplate(updated).length, 1)
  assert.deepEqual(
    store.templates().map((t) => t.engine),
    ['postgres'],
  )
})
test('Template validation bounds fields and reserves built-in completions', () => {
  assert.equal(templateIssue(draft, []), undefined)
  assert.deepEqual(validate('saveTemplate', draft), draft)
  for (const change of [
    { trigger: 'SEL' },
    { sql: '${x}'.repeat(65) },
    { engine: 'redis' as const },
    { trigger: '9wrong' },
    { name: '   ' },
    { sql: ' '.repeat(8193) },
  ])
    assert.ok(templateIssue({ ...draft, ...change }, []))
  for (const extra of [
    { id: 'mine' },
    { updated: 5 },
    { shared: true },
    { trigger: '!!!' },
    { sql: '\0' },
    { engine: 'custom' },
  ])
    assert.throws(() => validate('saveTemplate', { ...draft, ...extra }))
})
test('Pinned results own their rows and never retain source SQL, notices or table references', () => {
  const source = {
    ...grid([{ name: 'id', type: 'INT', origin: { table: 'users', column: 'id' } }], [[1]]),
    sql: 'sensitive query',
    more: true,
    notice: 'message',
  }
  const copy = freezeResult(source)
  source.rows[0][0] = 2
  source.fields[0].name = 'new'
  assert.deepEqual(copy.rows, [[1]])
  assert.equal(copy.fields[0].name, 'id')
  assert.equal(copy.more, true)
  for (const key of ['sql', 'notice', 'origin']) assert.ok(!JSON.stringify(copy).includes(key))
  assert.throws(() => freezeResult(grid([field('blob')], [['x'.repeat(8_000_000)]])))
})
test('Compare handles reordered projections, composite keys, nulls, high precision and row order', () => {
  const id = field('id', 'BIGINT'),
    tenant = field('tenant'),
    amount = field('amount', 'DECIMAL(40,8)')
  const a = grid(
    [id, tenant, amount],
    [
      ['123456789123456789', 'A', '1.100'],
      [1, 'A', '1.0000000000000001'],
      [2, 'B', null],
      [1, 'B', null],
    ],
  )
  const b = grid(
    [amount, id, tenant],
    [
      ['1.0', 1, 'A'],
      [0, 1, 'B'],
      [1.1, '123456789123456789', 'A'],
      [null, 3, 'B'],
    ],
  )
  const { common } = alignResults(a, b)
  const result = compareResults(a, b, common, [1, 2])
  assert.deepEqual(result.counts, { removed: 1, added: 1, changed: 2, same: 1 })
  const changes = differenceGrid(common, result.changes, 'changed')
  assert.equal(changes.grid.rows.length, 4)
  assert.equal(changes.grid.rows[0][3], '1.0000000000000001')
  assert.equal(changes.cellTone(changes.grid.rows[0], 3), 'diff-before')
  assert.equal(changes.cellTone(changes.grid.rows[0], 4), '')
  assert.throws(() => compareResults(a, b, common, [1]), /重复/)
  assert.throws(() => compareResults(a, b, common, [0]), /NULL/)
  assert.equal(compareResults(a, b, common, []).counts.changed, 4)
})
test('Aliases match by occurrence, missing or binary columns are reported and never guessed', () => {
  const fields = ['n', 'n', 'n_2', ''].map((v) => field(v))
  assert.deepEqual(uniqueNames(fields), ['n', 'n_2', 'n_2_2', 'column_4'])
  const a = grid([field('n'), field('n'), field('bin', 'BLOB'), field('missing')], [['', null, 'binary', 1]])
  const b = grid([field('n'), field('n'), field('bin'), field('new')], [['', 'null', 'binary', 2]])
  const { common, ignored } = alignResults(a, b)
  assert.deepEqual(ignored, ['bin', 'new', 'missing'])
  assert.equal(common.length, 2)
  assert.deepEqual(compareResults(a, b, common, []).changes[0].columns, [1])
  assert.throws(() => compareResults(a, b, [], []))
})
test('Decimal totals preserve scale, handle scientific notation, negative averages and empty inputs', () => {
  const total = new DecimalTotal()
  assert.equal(total.value(), null)
  for (const value of ['-1.0', '2e-1', '-0.2']) assert.ok(total.add(value))
  assert.equal(total.value(), '-1')
  assert.equal(total.value(true), '-0.333333')
  assert.equal(total.add('1e99999999'), false)
  assert.equal(total.add('N/A'), false)
  assert.equal(total.value(), '-1')
  const exact = new DecimalTotal()
  for (const value of ['9007199254740993.01', '0.09', 1e3, '-2e-8']) assert.ok(exact.add(value))
  assert.equal(exact.value(), '9007199254741993.09999998')
})
test('Groups distinguish null and empty string and count repeated decimals once, with drill-down', () => {
  const rows = grid(
    [field('team'), field('value', 'numeric')],
    [
      ['A', '0.1'],
      ['A', '0.20'],
      ['A', '0.10'],
      ['A', null],
      [null, null],
      ['', 1],
    ],
  )
  const summary = groupResult(rows, [0], 1)
  assert.equal(summary.grid.rows.length, 3)
  assert.deepEqual(summary.grid.rows[0], ['A', 4, 3, 1, 2, '0.4', '0.133333', '0.1', '0.20'])
  assert.deepEqual(summary.grid.rows[1], [null, 1, 0, 1, 0, null, null, null, null])
  assert.deepEqual(summary.members.get(summary.grid.rows[0]), rows.rows.slice(0, 4))
  assert.deepEqual(groupResult(rows, [], 0).grid.rows, [[6, 5, 1, 2]])
  assert.deepEqual(groupResult({ ...rows, rows: [] }, [], 1).grid.rows, [
    [0, 0, 0, 0, null, null, null, null],
  ])
  const invalid = groupResult(grid([field('n', 'NUMERIC')], [[2], ['Infinity']]), [], 0)
  assert.ok(invalid.incomplete)
  assert.deepEqual(invalid.grid.rows, [[2, 2, 0, 2, null, null, null, null]])
})
