import type { Engine, Grid } from './model'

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
  if (/seq[ _]scan|^(?:rev)?scan\b|tablefullscan|^readfrom/i.test(op)) return 'scan'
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
        ['节点编号', text(key)],
        ['父节点', text(parentId)],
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
const parse: Record<Engine, (grid: Grid) => PlanStep[]> = {
  postgres: jsonPlan,
  clickhouse: jsonPlan,
  sqlite,
  mysql,
  mariadb: mysql,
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
