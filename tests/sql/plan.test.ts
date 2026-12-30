import test from 'node:test'
import assert from 'node:assert/strict'
import { explainPlan, needsReview, visibleSteps } from '../../src/shared/sql/plan'
import type { Cell, Grid } from '../../src/shared/model'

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

test('TiDB indented operators and CockroachDB text plans preserve scan depth and estimates', () => {
  const ti = explainPlan(
    'tidb',
    grid(
      ['id', 'estRows', 'task', 'access object', 'operator info'],
      [
        ['Limit_7', '1.00', 'root', '', 'offset:0, count:1'],
        ['└─TableReader_11', '1.00', 'root', '', 'data:Limit_10'],
        ['  └─Limit_10', '1.00', 'cop[tikv]', '', 'offset:0, count:1'],
        ['    └─TableFullScan_9', '1.00', 'cop[tikv]', 'table:t', 'keep order:false, stats:pseudo'],
      ],
    ),
  )
  assert.deepEqual(
    ti.steps.map((s) => s.depth),
    [0, 1, 2, 3],
  )
  assert.equal(ti.steps[3].relation, 't')
  assert.equal(ti.steps[3].kind, 'scan')
  assert.equal(ti.steps[3].rows, 1)
  assert.equal(visibleSteps(ti.steps, new Set(['1'])).length, 2)
  const cr = explainPlan(
    'cockroachdb',
    grid(
      ['info'],
      [
        'distribution: local',
        'vectorized: true',
        '',
        '• limit',
        '│ count: 1',
        '│',
        '└── • filter',
        "    │ filter: name = 'test'",
        '    │',
        '    └── • scan',
        '          estimated row count: 1,245 (100% of the table)',
        '          table: orders@orders_pkey',
        '          spans: FULL SCAN (SOFT LIMIT)',
        'index recommendations: 1',
        '1. type: index creation',
      ].map((line) => [line]),
    ),
  )
  assert.deepEqual(
    cr.steps.map((s) => s.depth),
    [0, 1, 2],
  )
  assert.equal(cr.steps[2].index, 'orders_pkey')
  assert.equal(cr.steps[2].kind, 'scan')
  assert.equal(cr.steps[2].rows, 1245)
  assert.equal(visibleSteps(cr.steps, new Set(['0'])).length, 1)
  const lookup = explainPlan(
    'cockroachdb',
    grid(['info'], [['• scan'], ['  table: orders@pkey'], ['  spans: [/2 - /2]']]),
  )
  assert.equal(lookup.steps[0].kind, 'index')
})

test('DuckDB and ClickHouse JSON plans map engine-specific scans, sorts and table names', () => {
  const tree = [
    {
      name: 'ORDER_BY',
      extra_info: {},
      children: [
        {
          name: 'SEQ_SCAN',
          extra_info: { Table: 'sales.main.orders', Type: 'Sequential Scan', 'Estimated Cardinality': '120' },
          children: [],
        },
      ],
    },
  ]
  const duck = explainPlan(
    'duckdb',
    grid(['explain_key', 'explain_value'], [['physical_plan', JSON.stringify(tree)]]),
  )
  assert.equal(duck.steps[0].kind, 'sort')
  assert.equal(duck.steps[1].kind, 'scan')
  assert.equal(duck.steps[1].relation, 'orders')
  assert.equal(duck.steps[1].rows, 120)
  const payload = [
    {
      Plan: {
        'Node Type': 'Sorting',
        Plans: [{ 'Node Type': 'ReadFromMergeTree', Description: 'default.orders' }],
      },
    },
  ]
  const ch = explainPlan('clickhouse', grid(['explain'], [[JSON.stringify(payload)]]))
  assert.equal(ch.steps[1].parent, '0')
  assert.equal(ch.steps[1].relation, 'default.orders')
  assert.equal(ch.steps[1].kind, 'scan')
  assert.deepEqual(explainPlan('duckdb', grid(['explain_value'], [['bad data']])).steps, [])
})

test('OceanBase and seekdb reconstruct split JSON, order child operators and distinguish time from cost', () => {
  const tree = {
    ID: 0,
    OPERATOR: 'MERGE JOIN ',
    NAME: '',
    'EST.ROWS': 3,
    'EST.TIME(us)': 42,
    CHILD_2: { ID: 2, OPERATOR: 'TABLE FULL SCAN', NAME: '客户', 'EST.ROWS': 8 },
    CHILD_1: {
      ID: 1,
      OPERATOR: 'TABLE RANGE SCAN',
      NAME: 'orders(idx_price)',
      'EST.ROWS': 2,
      output: 'output([orders.price])',
    },
  }
  const lines = JSON.stringify(tree, null, 2)
    .split('\n')
    .map((s) => [s])
  for (const engine of ['oceanbase', 'seekdb'] as const) {
    const { steps } = explainPlan(engine, grid(['Query Plan'], lines))
    assert.deepEqual(
      steps.map((s) => [s.kind, s.depth, s.parent]),
      [
        ['join', 0, undefined],
        ['index', 1, '0'],
        ['scan', 1, '0'],
      ],
    )
    assert.equal(steps[0].cost, undefined)
    assert.ok(steps[0].facts.some(([label, value]) => label.includes('µs') && value === '42'))
    assert.equal(steps[1].index, 'idx_price')
    assert.equal(steps[1].relation, 'orders')
    assert.equal(steps[1].rows, 2)
    assert.deepEqual(
      steps.filter(needsReview).map((s) => s.relation),
      ['客户'],
    )
    assert.equal(visibleSteps(steps, new Set(['0'])).length, 1)
    const partial = explainPlan(engine, { ...grid(['Query Plan'], lines.slice(0, -2)), more: true })
    assert.deepEqual(partial, { steps: [], truncated: true })
    assert.equal(
      explainPlan(engine, grid(['Query Plan'], [[JSON.stringify({ OPERATOR: 'TABLE GET', NAME: 'events' })]]))
        .steps[0].kind,
      'index',
    )
  }
})
