import { tr } from '../i18n'
import type { Engine, Grid } from '../model'

export type PlanKind = 'scan' | 'index' | 'sort' | 'join' | 'temp' | 'other'
export interface PlanStep {
  id: string
  parent?: string
  depth: number
  kind: PlanKind
  operation: string
  relation?: string
  index?: string
  rows?: number
  cost?: number
  detail: string
  facts: [string, string][]
}
export interface Plan {
  steps: PlanStep[]
  truncated: boolean
}
const text = (v: unknown) => (v === null || v === undefined ? '' : String(v))
const number = (v: unknown) => (text(v) && Number.isFinite(Number(v)) ? Number(v) : undefined)
const kindOf = (op: string): PlanKind => {
  if (/index|bitmap|primary key|^search\b/i.test(op)) return 'index'
  if (/temp|materialize/i.test(op)) return 'temp'
  if (/sort|^order_by$|^top_?n$/i.test(op)) return 'sort'
  if (/seq[ _]scan|^(?:rev)?scan\b|^table (?:access full|scan)|tablefullscan|^readfrom/i.test(op))
    return 'scan'
  if (/join|nested loop/i.test(op)) return 'join'
  return 'other'
}
function sqlite(grid: Grid): PlanStep[] {
  const ids = new Map<string, string>()
  for (const [i, row] of grid.rows.entries()) ids.set(text(row[0]), String(i))
  const depths = new Map<string, number>()
  return grid.rows.map(([key, parentId, , raw], i) => {
    const parent = ids.get(text(parentId))
    const depth = parent !== undefined && depths.has(parent) ? depths.get(parent)! + 1 : 0
    depths.set(String(i), depth)
    const detail = text(raw)
    const m = /^(SCAN|SEARCH)(?: TABLE)?\s+(.+?)(?: USING |$)/i.exec(detail)
    const index =
      detail.match(/ USING (?:COVERING )?INDEX (.+?)(?: \(|$)/i)?.[1] ??
      detail.match(/ USING ((?:INTEGER )?PRIMARY KEY|AUTOMATIC .+?INDEX)/i)?.[1]
    const operation = m ? m[1] : detail.split(' (')[0]
    return {
      id: String(i),
      parent: depth ? parent : undefined,
      depth,
      operation,
      relation: m?.[2],
      index,
      kind: index ? 'index' : kindOf(operation),
      detail,
      facts: [
        [tr('节点编号'), text(key)],
        [tr('父节点'), text(parentId)],
      ],
    }
  })
}
type Json = Record<string, unknown>
function jsonPlan(grid: Grid, duck = false): PlanStep[] {
  const root = JSON.parse(text(grid.rows[0]?.[duck ? 1 : 0]))?.[0]
  const top = (duck ? root : root?.Plan) as Json | undefined
  if (!top) return []
  const stack: { plan: Json; parent?: string; depth: number }[] = [{ plan: top, depth: 0 }]
  const steps: PlanStep[] = []
  while (stack.length && steps.length < 5000) {
    const { plan, parent, depth } = stack.pop()!
    const operation = text(duck ? plan.name : plan['Node Type'])
    if (!operation) return []
    const info = duck ? ((plan.extra_info as Json) ?? {}) : plan
    const relation = duck
      ? text(info.Table).split('.').at(-1) || undefined
      : text(
          plan['Relation Name'] ??
            plan['CTE Name'] ??
            plan['Alias'] ??
            plan['Table'] ??
            (/^ReadFrom/.test(operation) ? plan.Description : undefined),
        ) || undefined
    const index = text(plan['Index Name']) || undefined
    const rows = number(duck ? info['Estimated Cardinality'] : plan['Plan Rows'])
    const cost = number(plan['Total Cost'])
    const id = String(steps.length)
    const facts: [string, string][] = []
    for (const [k, v] of Object.entries(info)) {
      if (
        ['Plans', 'Node Type', 'Relation Name', 'Index Name', 'Plan Rows', 'Total Cost'].includes(k) ||
        v == null
      )
        continue
      if (k === 'Alias' && v === relation) continue
      facts.push([k, typeof v === 'object' ? JSON.stringify(v) : text(v)])
    }
    const detail = [
      operation,
      relation,
      index,
      ...facts.filter(([k]) => /Cond|Filter|Key/.test(k)).map(([k, v]) => k + ' · ' + v),
    ]
      .filter(Boolean)
      .join('   ')
    steps.push({
      id,
      parent,
      depth,
      kind: duck && /index/i.test(text(info.Type)) ? 'index' : kindOf(operation),
      operation,
      relation,
      index,
      rows,
      cost,
      detail,
      facts,
    })
    const children = duck ? plan.children : plan.Plans
    if (Array.isArray(children))
      for (let i = children.length - 1; i >= 0; i--)
        stack.push({ plan: children[i], parent: id, depth: depth + 1 })
  }
  return steps
}
// OceanBase and seekdb send one JSON document split across many result rows.
// CHILD_n keys belong to their parent. EST.TIME(us) is time, not cost.
function oceanbase(grid: Grid): PlanStep[] {
  const root = JSON.parse(grid.rows.map(([line]) => text(line)).join('\n'))
  const stack: { plan: Json; parent?: string; depth: number }[] = [{ plan: root, depth: 0 }]
  const steps: PlanStep[] = []
  while (stack.length && steps.length < 5000) {
    const { plan, parent, depth } = stack.pop()!
    const operation = text(plan.OPERATOR).trim()
    if (!operation) return []
    const id = String(steps.length)
    const name = text(plan.NAME).trim()
    const match = /^(.+)\(([^()]+)\)$/.exec(name)
    const relation = match?.[1] || name || undefined
    const index = match?.[2]
    const kind =
      index || /^TABLE (?:MULTI-)?(?:GET|RANGE SCAN)$/i.test(operation)
        ? 'index'
        : /^TABLE FULL SCAN$/i.test(operation)
          ? 'scan'
          : kindOf(operation)
    const facts: [string, string][] = []
    const children: [number, Json][] = []
    for (const [k, v] of Object.entries(plan)) {
      const child = /^CHILD_(\d+)$/i.exec(k)
      if (child) children.push([Number(child[1]), v as Json])
      else if (!['OPERATOR', 'NAME', 'EST.ROWS', 'COST'].includes(k) && v != null)
        facts.push([
          k === 'EST.TIME(us)' ? tr('预估时间 (µs)') : k,
          typeof v === 'object' ? JSON.stringify(v) : text(v),
        ])
    }
    steps.push({
      id,
      parent,
      depth,
      operation,
      relation,
      index,
      kind,
      rows: number(plan['EST.ROWS']),
      cost: number(plan.COST),
      detail: [operation, name].filter(Boolean).join('   '),
      facts,
    })
    for (const [, child] of children.sort(([a], [b]) => b - a))
      stack.push({ plan: child, parent: id, depth: depth + 1 })
  }
  return steps
}
function tidb(grid: Grid): PlanStep[] {
  const labels = grid.fields.map((f) => f.name.toLowerCase())
  const path: string[] = []
  return grid.rows.map((row, i) => {
    const get = (key: string) => text(row[labels.indexOf(key)])
    const raw = get('id')
    const prefix = raw.match(/^[ │├└─]*/)?.[0] ?? ''
    const depth = Math.min(path.length, Math.floor(prefix.length / 2))
    const operation = raw.slice(prefix.length).replace(/_\d+$/, '')
    const object = get('access object')
    const id = String(i)
    path.length = depth
    const parent = path.at(-1)
    path.push(id)
    return {
      id,
      parent,
      depth,
      operation,
      kind: kindOf(operation),
      rows: number(get('estrows')),
      relation: object.match(/table:([^,]+)/i)?.[1],
      index: object.match(/index:([^,(]+)/i)?.[1],
      detail: [operation, object, get('operator info')].filter(Boolean).join('   '),
      facts: grid.fields.map((f, j) => [f.name, text(row[j])]),
    }
  })
}
function cockroach(grid: Grid): PlanStep[] {
  const steps: PlanStep[] = []
  const path: string[] = []
  for (const [raw] of grid.rows) {
    const line = text(raw)
    const node = /^([ │├└─]*)•\s+(.+)$/.exec(line)
    if (node) {
      const operation = node[2]
      const id = String(steps.length)
      const depth = Math.min(path.length, Math.floor(node[1].length / 4))
      path.length = depth
      steps.push({
        id,
        parent: path.at(-1),
        depth,
        operation,
        kind: kindOf(operation),
        detail: operation,
        facts: [],
      })
      path.push(id)
      continue
    }
    const step = steps.at(-1)
    const fact = line.replace(/^[ │]+/, '')
    if (!step || !fact) continue
    if (fact.startsWith('index recommendations:')) break
    const [key, ...rest] = fact.split(': ')
    const value = rest.join(': ')
    step.facts.push([key, value])
    if (key === 'table') {
      const [table, index] = value.split('@')
      step.relation = table
      step.index = index
      step.detail += '   ' + value
    }
    if (key === 'estimated row count') step.rows = number(value.split(' ')[0].replaceAll(',', ''))
    if (key === 'spans' && step.kind === 'scan' && !value.includes('FULL SCAN')) step.kind = 'index'
  }
  return steps
}
function mysql(grid: Grid): PlanStep[] {
  const labels = grid.fields.map((f) => f.name.toLowerCase())
  return grid.rows.map((row, i) => {
    const get = (k: string) => text(row[labels.indexOf(k)])
    const operation = get('type') || get('select_type') || 'EXPLAIN'
    const relation = get('table') || undefined
    const extra = get('extra')
    const index = get('key') || undefined
    const kind: PlanKind =
      operation === 'ALL'
        ? 'scan'
        : index || /^(eq_ref|ref|range|index|const|ref_or_null)$/i.test(operation)
          ? 'index'
          : kindOf(extra)
    const facts: [string, string][] = []
    grid.fields.forEach((f, j) => {
      if (!['table', 'key', 'rows', 'type', 'extra'].includes(labels[j]) && row[j] != null)
        facts.push([f.name, text(row[j])])
    })
    return {
      id: String(i),
      depth: 0,
      kind,
      operation,
      relation,
      index,
      rows: number(get('rows')),
      detail: [operation, relation, index, extra].filter(Boolean).join('   '),
      facts,
    }
  })
}
function operatorPlan(grid: Grid, oracle: boolean): PlanStep[] {
  const fields = new Map(grid.fields.map((f, i) => [f.name.toLowerCase(), i]))
  const seen = new Map<string, PlanStep>()
  return grid.rows.map((row, i) => {
    const get = (key: string) => text(row[fields.get(key) ?? -1])
    const raw = get(oracle ? 'id' : 'nodeid')
    const parent = seen.get(get(oracle ? 'parent_id' : 'parent'))
    const operation = oracle
      ? [get('operation'), get('options')].filter(Boolean).join(' ')
      : get('physicalop') || get('logicalop') || get('type') || 'SELECT'
    const object = get('object_name')
    const kind = kindOf(operation)
    const arg = get('argument') || get('stmttext')
    const match =
      /OBJECT:\(\[((?:[^\]]|\]\])+)\]\.\[((?:[^\]]|\]\])+)\]\.\[((?:[^\]]|\]\])+)\](?:\.\[((?:[^\]]|\]\])+)\])?/i.exec(
        arg,
      )
    const index = oracle
      ? /^INDEX\b/i.test(operation)
        ? object
        : undefined
      : match?.[4]?.replaceAll(']]', ']')
    const relation = oracle ? (!index && object) || undefined : match?.[3]?.replaceAll(']]', ']')
    const detail = oracle
      ? [operation, object, get('access_predicates'), get('filter_predicates')].filter(Boolean).join('   ')
      : arg.trim()
    const facts: [string, string][] = []
    grid.fields.forEach((f, j) => {
      if (
        row[j] != null &&
        !['stmttext', 'argument', 'operation', 'options', 'physicalop', 'object_name'].includes(
          f.name.toLowerCase(),
        )
      )
        facts.push([f.name, text(row[j])])
    })
    const step: PlanStep = {
      id: String(i),
      parent: parent?.id,
      depth: parent ? parent.depth + 1 : 0,
      operation,
      kind,
      index,
      relation,
      rows: number(get(oracle ? 'cardinality' : 'estimaterows')),
      cost: number(get(oracle ? 'cost' : 'totalsubtreecost')),
      detail,
      facts,
    }
    if (raw) seen.set(raw, step)
    return step
  })
}
function quest(grid: Grid): PlanStep[] {
  const steps: PlanStep[] = [],
    parents: string[] = []
  for (const [raw] of grid.rows) {
    const line = text(raw),
      operation = line.trim()
    if (!operation) continue
    const id = String(steps.length),
      depth = Math.min(parents.length, Math.floor((line.length - line.trimStart().length) / 4))
    parents.length = depth
    steps.push({
      id,
      parent: parents.at(-1),
      depth,
      operation,
      kind: kindOf(operation),
      detail: operation,
      facts: [],
    })
    parents.push(id)
    if (steps.length >= 5000) break
  }
  return steps
}
function firebird(grid: Grid): PlanStep[] {
  const steps: PlanStep[] = []
  for (const [raw] of grid.rows) {
    const detail = text(raw)
    const parts = [
      ...detail.matchAll(/(?:"((?:[^"]|"")+)"|([\w$]+))\s+(NATURAL|INDEX\s*\(([^)]*)\)|ORDER\s+([\w$]+))/gi),
    ]
    const branch = parts.length > 1 || /\b(SORT|JOIN|MERGE|HASH)\s*\(/i.test(detail)
    const parent = String(steps.length)
    if (branch || !parts.length) {
      const operation = detail.match(/\b(SORT|JOIN|MERGE|HASH)\s*\(/i)?.[1] || 'PLAN'
      steps.push({
        id: parent,
        depth: 0,
        kind: operation === 'SORT' ? 'sort' : branch ? 'join' : 'other',
        operation,
        detail,
        facts: [],
      })
    }
    for (const [, quoted, plain, access, list, ordered] of parts) {
      const index = list ?? ordered
      steps.push({
        id: String(steps.length),
        depth: branch ? 1 : 0,
        parent: branch ? parent : undefined,
        kind: index ? 'index' : 'scan',
        operation: access.split(/\s/)[0],
        relation: quoted?.replaceAll('""', '"') ?? plain,
        index,
        detail,
        facts: [],
      })
    }
  }
  return steps
}
const parse: Record<Engine, (grid: Grid) => PlanStep[]> = {
  sqlserver: (g) => operatorPlan(g, false),
  oracle: (g) => operatorPlan(g, true),
  postgres: jsonPlan,
  clickhouse: jsonPlan,
  redis: () => [],
  mongodb: () => [],
  neo4j: () => [],
  prometheus: () => [],
  elasticsearch: () => [],
  opensearch: () => [],
  questdb: quest,
  firebird,
  sqlite,
  mysql,
  mariadb: mysql,
  oceanbase,
  seekdb: oceanbase,
  duckdb: (g) => jsonPlan(g, true),
  tidb,
  cockroachdb: cockroach,
}
export function explainPlan(engine: Engine, grid: Grid): Plan {
  try {
    const steps = parse[engine](grid)
    return { steps, truncated: grid.more || steps.length >= 5000 }
  } catch {
    return { steps: [], truncated: grid.more }
  }
}
export function visibleSteps(steps: PlanStep[], collapsed: ReadonlySet<string>) {
  const hidden = new Set<string>()
  return steps.filter((step) => {
    if (step.parent !== undefined && (collapsed.has(step.parent) || hidden.has(step.parent))) {
      hidden.add(step.id)
      return false
    }
    return true
  })
}
export const needsReview = (s: PlanStep) =>
  ['scan', 'temp', 'sort'].includes(s.kind) || /using filesort|using temporary/i.test(s.detail)
