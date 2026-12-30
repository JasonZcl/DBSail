import { tr } from '../../../shared/i18n'
import { useMemo, useState } from 'react'
import {
  ArrowDownWideNarrow,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Copy,
  Database,
  GitMerge,
  Layers3,
  ListTree,
  ScanSearch,
  Search,
  Table2,
  Workflow,
} from 'lucide-react'
import type { Engine, QueryResult } from '../../../shared/model'
import {
  explainPlan,
  needsReview,
  visibleSteps,
  type PlanKind,
  type PlanStep,
} from '../../../shared/sql/plan'
import { Button, cx, Empty, IconButton } from '../../primitives'
import { copyText, tableBy } from '../../state'
import { openTable } from '../../workbench'
import './plan.css'

const styles = {
  index: {
    get title() {
      return tr('索引访问')
    },
    icon: ScanSearch,
  },
  scan: {
    get title() {
      return tr('全表扫描')
    },
    icon: Database,
  },
  sort: {
    get title() {
      return tr('排序')
    },
    icon: ArrowDownWideNarrow,
  },
  join: {
    get title() {
      return tr('表连接')
    },
    icon: GitMerge,
  },
  temp: {
    get title() {
      return tr('临时结构')
    },
    icon: Layers3,
  },
  other: {
    get title() {
      return tr('执行步骤')
    },
    icon: Workflow,
  },
} satisfies Record<PlanKind, { title: string; icon: typeof Database }>
function advice(step: PlanStep) {
  if (/using filesort|using temporary/i.test(step.detail))
    return tr('此步骤包含额外排序或临时表。可对照筛选、分组和排序字段检查现有索引。')
  if (step.kind === 'scan')
    return tr(
      '引擎计划扫描数据。小表和需要大量记录的查询常用这种方式。若只需要少量记录，可检查筛选条件和可用索引。',
    )
  if (step.kind === 'index')
    return /(?:^| )SCAN$/i.test(step.operation) || step.operation === 'index'
      ? tr('计划遍历索引。若仍需读取大量条目，可结合过滤范围检查。')
      : tr('计划通过索引或主键访问数据，可核对命中字段和查询条件。')
  if (step.kind === 'temp' || step.kind === 'sort')
    return tr('计划需要中间结果或额外排序。可检查 ORDER BY、GROUP BY 或 DISTINCT 是否需要处理全部记录。')
  if (step.kind === 'join') return tr('结合输入节点的预估行数，检查连接字段与关联条件是否符合预期。')
  return tr('此处展示数据库返回的计划。可切换到结果集查看原始输出。')
}
function Detail({ step, profile }: { step: PlanStep; profile: string }) {
  const link = step.relation && tableBy(profile, step.relation)
  const { icon: Icon, title } = styles[step.kind]
  return (
    <aside className="plan-inspector">
      <div className="plan-caption">
        <Icon size={16} />
        <strong>{title}</strong>
        <span className="grow" />
        <IconButton
          small
          icon={Copy}
          title={tr('复制节点详情')}
          onClick={() => copyText([step.detail, ...step.facts.map(([k, v]) => k + '  ' + v)].join('\n'))}
        />
      </div>
      <code>{step.detail}</code>
      <dl>
        {step.relation && (
          <>
            <dt>{tr('对象')}</dt>
            <dd>{step.relation}</dd>
          </>
        )}
        {step.index && (
          <>
            <dt>{tr('使用索引')}</dt>
            <dd>{step.index}</dd>
          </>
        )}
        {step.rows !== undefined && (
          <>
            <dt>{tr('预估行数')}</dt>
            <dd>{step.rows.toLocaleString()}</dd>
          </>
        )}
        {step.cost !== undefined && (
          <>
            <dt>{tr('预估总成本')}</dt>
            <dd>{step.cost.toLocaleString()}</dd>
          </>
        )}
        {step.facts.map(([k, v], i) => (
          <div key={i}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p>{advice(step)}</p>
      {link && (
        <Button small icon={Table2} onClick={() => openTable(profile, link.name, 'indexes')}>
          {tr('查看 {0} 的索引', link.name)}
        </Button>
      )}
    </aside>
  )
}

export function PlanPane({ grid, engine, profile }: { grid: QueryResult; engine: Engine; profile: string }) {
  const { steps, truncated } = useMemo(() => explainPlan(engine, grid), [engine, grid])
  const [selected, pick] = useState<string>()
  const [collapsed, fold] = useState(new Set<string>())
  const [query, search] = useState('')
  const [flagged, filter] = useState(false)
  const branches = new Set(steps.map((s) => s.parent))
  const alerts = steps.filter(needsReview).length
  const hasRows = steps.some((s) => s.rows !== undefined)
  const metric = (s: PlanStep) => s.rows
  const peak = steps.reduce((n, s) => Math.max(n, metric(s) ?? 0), 0)
  const needle = query.trim().toLowerCase()
  const filtered = !!needle || flagged
  const items = filtered
    ? steps.filter(
        (s) =>
          (!flagged || needsReview(s)) &&
          [s.detail, s.operation, styles[s.kind].title, s.index, s.relation]
            .join(' ')
            .toLowerCase()
            .includes(needle),
      )
    : visibleSteps(steps, collapsed)
  const focus = items.find((s) => s.id === selected) ?? items[0]
  function toggle(id: string) {
    const next = new Set(collapsed)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    fold(next)
  }
  if (!steps.length)
    return (
      <Empty
        icon={ListTree}
        title={tr('没有可解析的计划')}
        description={tr('请切换到结果集查看数据库原始输出。')}
      />
    )
  return (
    <div className="plan">
      <div className="plan-bar">
        <div className="input-icon">
          <Search size={14} />
          <input
            value={query}
            aria-label={tr('查找计划节点')}
            placeholder={tr('筛选节点、表或索引…')}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <Button
          tone={flagged ? 'soft' : 'ghost'}
          small
          disabled={!alerts}
          onClick={() => filter(!flagged)}
          aria-pressed={flagged}
        >
          {tr('关注项 ')}
          {alerts}
        </Button>
        {branches.size > 1 && (
          <IconButton
            small
            icon={ChevronsDownUp}
            title={collapsed.size ? tr('展开全部节点') : tr('折叠全部节点')}
            disabled={filtered}
            onClick={() => fold(collapsed.size ? new Set() : new Set(steps.map((s) => s.id)))}
          />
        )}
        <span className="grow" />
        <small>
          {truncated ? tr('部分计划 · ') : ''}
          {items.length} {tr('个节点 ·')}{' '}
          {engine === 'sqlserver'
            ? tr('SHOWPLAN_ALL 预估计划')
            : engine === 'oracle'
              ? tr('EXPLAIN PLAN 预估计划')
              : tr('预估计划，未使用 ANALYZE')}
        </small>
      </div>
      <div className="plan-main">
        <div className="plan-list">
          <div className="plan-line plan-head">
            <span>{tr('访问方式与对象')}</span>
            <span>{tr('索引 / 操作')}</span>
            <span>{hasRows ? tr('预估行数') : tr('类型')}</span>
          </div>
          {items.map((s) => {
            const { icon: Icon, title } = styles[s.kind]
            return (
              <div className={cx('plan-line', focus?.id === s.id && 'active', s.kind)} key={s.id}>
                <div
                  className="plan-branch"
                  style={{ paddingLeft: filtered ? 0 : Math.min(s.depth, 12) * 16 }}
                >
                  {!filtered && branches.has(s.id) ? (
                    <button
                      onClick={() => toggle(s.id)}
                      title={collapsed.has(s.id) ? tr('展开子节点') : tr('折叠子节点')}
                    >
                      {collapsed.has(s.id) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    </button>
                  ) : (
                    <i />
                  )}
                  <Icon size={16} />
                </div>
                <button
                  className="plan-node"
                  title={s.detail}
                  aria-pressed={focus?.id === s.id}
                  onClick={() => pick(s.id)}
                >
                  <span
                    className="truncate"
                    style={{ paddingLeft: 53 + (filtered ? 0 : Math.min(s.depth, 12) * 16) }}
                  >
                    <b>{s.operation}</b>
                    {s.relation && <strong>{s.relation}</strong>}
                  </span>
                  <span className="truncate">
                    {s.index ||
                      (/PRIMARY KEY/i.test(s.detail) ? 'PRIMARY KEY' : engine === 'sqlite' ? '—' : title)}
                  </span>
                  {hasRows ? (
                    <span className="plan-est">
                      {s.rows?.toLocaleString() ?? '—'}
                      {peak > 0 && (
                        <i
                          style={{ width: (100 * (metric(s) ?? 0)) / peak + '%' }}
                          title={tr('相对预估行数')}
                        />
                      )}
                    </span>
                  ) : (
                    <span>
                      <small>{title}</small>
                    </span>
                  )}
                </button>
              </div>
            )
          })}
          {!items.length && <p className="plan-empty">{tr('没有匹配的节点')}</p>}
        </div>
        {focus && <Detail step={focus} profile={profile} key={focus.id} />}
      </div>
    </div>
  )
}
