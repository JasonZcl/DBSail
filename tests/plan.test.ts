import test from 'node:test'
import assert from 'node:assert/strict'
import { explainPlan, needsReview, visibleSteps } from '../src/shared/plan'
import type { Cell, Grid } from '../src/shared/model'

const grid = (names: string[], rows: Cell[][]): Grid => ({
  fields: names.map((name) => ({ name, type: 'TEXT' })),
  rows,
  affected: 0,
  more: false,
})
test('SQLite plan separates a primary-key search and index walk from full scans, tracks parents and temporary sorts', () => {
  const plan = explainPlan(
    'sqlite',
    grid(
      ['id', 'parent', 'notused', 'detail'],
      [
        [3, 0, 0, 'SCAN o USING INDEX idx_orders_date'],
        [7, 0, 0, 'SEARCH c USING INTEGER PRIMARY KEY (rowid=?)'],
        [12, 0, 0, 'CORRELATED SCALAR SUBQUERY 1'],
        [17, 12, 0, 'SCAN items'],
        [25, 0, 0, 'USE TEMP B-TREE FOR ORDER BY'],
      ],
    ),
  )
  assert.deepEqual(
    plan.steps.map((s) => s.kind),
    ['index', 'index', 'other', 'scan', 'temp'],
  )
  assert.deepEqual(
    plan.steps.filter(needsReview).map((s) => s.id),
    ['3', '4'],
  )
  assert.equal(plan.steps[0].index, 'idx_orders_date')
  assert.equal(plan.steps[3].depth, 1)
  assert.equal(visibleSteps(plan.steps, new Set(['2'])).length, 4)
})
test('PostgreSQL JSON plans retain nested costs, index names and predicates without interpreting SQL', () => {
  const payload = [
    {
      Plan: {
        'Node Type': 'Nested Loop',
        'Plan Rows': 11,
        'Total Cost': 24.65,
        Plans: [
          {
            'Node Type': 'Seq Scan',
            'Relation Name': 'orders',
            'Plan Rows': 31,
            Filter: 'status IS NOT NULL',
          },
          {
            'Node Type': 'Index Scan',
            'Index Name': 'customers_pkey',
            'Index Cond': '(id = o.customer_id)',
            'Relation Name': 'customers',
            'Plan Rows': 1,
          },
        ],
      },
    },
  ]
  const g = grid(['QUERY PLAN'], [[JSON.stringify(payload)]])
  const { steps } = explainPlan('postgres', g)
  assert.equal(steps[0].kind, 'join')
  assert.equal(steps[0].cost, 24.65)
  assert.equal(steps[2].index, 'customers_pkey')
  assert.match(steps[2].detail, /customer_id/)
  assert.equal(visibleSteps(steps, new Set(['0'])).length, 1)
  assert.deepEqual(explainPlan('postgres', grid(['QUERY PLAN'], [['unparseable']])).steps, [])
})
test('MySQL and MariaDB show table access order, estimated rows and Extra flags', () => {
  for (const e of ['mysql', 'mariadb'] as const) {
    const { steps } = explainPlan(
      e,
      grid(
        ['id', 'select_type', 'table', 'type', 'key', 'rows', 'Extra'],
        [
          [1, 'SIMPLE', 's', 'ALL', null, '8300', 'Using where'],
          [1, 'SIMPLE', 't', 'eq_ref', 'PRIMARY', 1, 'Using filesort'],
        ],
      ),
    )
    assert.equal(steps[0].rows, 8300)
    assert.equal(steps[0].kind, 'scan')
    assert.equal(steps[1].kind, 'index')
    assert.ok(needsReview(steps[1]))
  }
})
