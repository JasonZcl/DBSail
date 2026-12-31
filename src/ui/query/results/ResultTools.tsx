import { useMemo, useState } from 'react'
import { useLanguage } from '../../appearance'
import {
  ArrowLeft,
  ChartNoAxesCombined,
  FolderSearch,
  GitCompareArrows,
  Layers,
  LayoutDashboard,
  Share2,
  ListFilter,
  Pin,
  PencilLine,
  Sigma,
  Trash2,
} from 'lucide-react'
import { tr, rowCount, language } from '../../../shared/i18n'
import type { Cell, Grid, Profile, QueryResult } from '../../../shared/model'
import {
  alignResults,
  binaryField,
  compareResults,
  differenceGrid,
  displayFields,
  freezeResult,
  groupResult,
  numericField,
  snapshotLimit,
  type Difference,
  type Snapshot,
} from '../../../shared/sql/results'
import { ask, get, patchTab, set, tabTitle, toast, useApp, type ScriptTab } from '../../state'
import { Button, cx, Empty, IconButton, MenuButton } from '../../primitives'
import { message, uid, native } from '../../api'
import DataGrid from '../../grid/DataGrid'
import './resultTools.css'

interface Props {
  tab: ScriptTab
  p: Profile
  data?: QueryResult
}

function pin({ tab, p, data }: Props) {
  if (!data?.fields.length || data.error) return
  if (get().snapshots.length >= snapshotLimit)
    throw Error(tr('最多固定 {0} 份结果，请先移除一份', snapshotLimit))
  const snapshot: Snapshot = {
    id: uid(),
    created: Date.now(),
    engine: p.engine,
    connection: p.name,
    label: tabTitle(tab) + (tab.result && tab.result.length > 1 ? ' #' + (tab.resultIndex + 1) : ''),
    grid: freezeResult(data),
  }
  set((s) => ({ snapshots: [snapshot, ...s.snapshots] }))
  toast(tr('已固定 {0}，可在结果工具中查看或比对', rowCount(data.rows.length)))
}

export function ResultMenu(props: Props) {
  const { tab, data } = props
  const viewer = useApp((s) => s.info?.membership?.role === 'viewer')
  const count = useApp((s) => s.snapshots.length)
  const ready = !!data?.fields.length && !data.error
  const selected = ['snapshots', 'group', 'diff'].includes(tab.show)
  const label =
    tab.show === 'snapshots'
      ? tr('已固定的结果')
      : tab.show === 'diff'
        ? tr('比对结果')
        : tab.show === 'group'
          ? tr('分组统计')
          : tr('结果工具')
  const show = (show: ScriptTab['show']) => patchTab(tab.id, { show })
  return (
    <MenuButton
      small
      className="results-menu"
      tone={selected ? 'soft' : 'ghost'}
      title={tr('结果工具')}
      aria-label={tr('结果工具')}
      icon={ChartNoAxesCombined}
      disabled={!count && !ready}
      align="right"
      items={[
        {
          text: tr('固定当前结果'),
          icon: Pin,
          run: () => pin(props),
          disabled: !ready || tab.show === 'snapshots',
        },
        {
          text: tr('已固定的结果') + ' (' + count + ')',
          icon: Layers,
          disabled: !count,
          checked: tab.show === 'snapshots',
          run: () => show('snapshots'),
        },
        {
          text: tr('与固定结果比对'),
          icon: GitCompareArrows,
          disabled: !ready || !count,
          checked: tab.show === 'diff',
          run: () => show('diff'),
        },
        null,
        {
          text: tr('分组统计'),
          icon: Sigma,
          disabled: !ready,
          checked: tab.show === 'group',
          run: () => show('group'),
        },
        null,
        {
          text: tr('保存到仪表板…'),
          icon: LayoutDashboard,
          disabled: !ready || !data?.rows.length || !!tab.temporary,
          run: () =>
            data && set({ modal: { kind: 'report', grid: data, title: tabTitle(tab), share: false } }),
        },
        ...(!native && !viewer
          ? [
              {
                text: tr('分享只读结果…'),
                icon: Share2,
                disabled: !ready || !data?.rows.length || !!tab.temporary,
                run: () =>
                  data && set({ modal: { kind: 'report', grid: data, title: tabTitle(tab), share: true } }),
              },
            ]
          : []),
        { text: tr('报表仪表板…'), icon: LayoutDashboard, run: () => set({ modal: { kind: 'dashboard' } }) },
      ]}
    >
      <span>{label}</span>
      {!!count && <b>{count}</b>}
    </MenuButton>
  )
}
const toggle = (current: number[], k: number) =>
  current.includes(k) ? current.filter((i) => i !== k) : [...current, k]
function Columns({
  names,
  keys,
  change,
  caption,
  none,
}: {
  names: string[]
  keys: number[]
  change: (keys: number[]) => void
  caption: string
  none: string
}) {
  const summary = keys.length ? keys.map((i) => names[i]).join(', ') : none
  return (
    <MenuButton
      small
      tone="soft"
      icon={ListFilter}
      aria-label={caption}
      title={summary}
      items={[
        { text: none, checked: !keys.length, run: () => change([]) },
        null,
        ...names.flatMap((name, i) =>
          name ? [{ text: name, checked: keys.includes(i), run: () => change(toggle(keys, i)) }] : [],
        ),
      ]}
    >
      {caption}
      <span className="truncate">{summary}</span>
    </MenuButton>
  )
}
function SourceInfo({ grid }: { grid: Grid }) {
  return (
    <span className={cx('analysis-info', grid.more && 'warning')}>
      {grid.more
        ? tr('结果已截断，仅分析已加载的 {0}', rowCount(grid.rows.length))
        : tr('全部已加载结果 · {0}', rowCount(grid.rows.length))}
    </span>
  )
}

function GroupPanel({ grid, p }: { grid: Grid; p: Profile }) {
  const lang = useLanguage()
  const options = useMemo(() => displayFields(grid.fields).map((f) => (binaryField(f) ? '' : f.name)), [grid])
  const [metric, measure] = useState(() => {
    const numeric = options.findLastIndex((name, i) => !!name && numericField(grid, i, p.engine))
    return numeric < 0 ? options.findIndex(Boolean) : numeric
  })
  const [keys, change] = useState<number[]>(() => {
    const first = options.findIndex((name, i) => !!name && i !== metric && !numericField(grid, i, p.engine))
    return first < 0 ? [] : [first]
  })
  const [detail, inspect] = useState<Cell[][]>()
  const summary = useMemo(
    () => (metric >= 0 ? groupResult(grid, keys, metric, p.engine) : undefined),
    [grid, keys, metric, p.engine, lang],
  )
  if (!summary) return <Empty title={tr('选择非二进制列进行统计')} icon={Sigma} />
  if (detail)
    return (
      <>
        <div className="analysis-bar">
          <Button icon={ArrowLeft} small onClick={() => inspect(undefined)}>
            {tr('返回分组统计')}
          </Button>
          <b>
            {tr('分组明细')} · {rowCount(detail.length)}
          </b>
          <SourceInfo grid={grid} />
        </div>
        <DataGrid
          key="details"
          profile={p.id}
          name="group_details"
          grid={{ fields: displayFields(grid.fields), rows: detail, affected: 0, more: false }}
        />
      </>
    )
  return (
    <>
      <div className="analysis-bar">
        <Columns names={options} keys={keys} change={change} caption={tr('分组列')} none={tr('不分组')} />
        <label>
          {tr('统计列')}
          <select aria-label={tr('统计列')} value={metric} onChange={(e) => measure(Number(e.target.value))}>
            {options.map(
              (name, i) =>
                name && (
                  <option key={i} value={i}>
                    {name}
                  </option>
                ),
            )}
          </select>
        </label>
        <SourceInfo grid={grid} />
        <span className="analysis-info">{tr('双击分组查看明细')}</span>
      </div>
      {summary.incomplete && (
        <div className="analysis-warning">{tr('部分数字超出范围或格式无效，相关组仅显示计数')}</div>
      )}
      <DataGrid
        key={lang + keys.join('-') + ':' + metric}
        grid={summary.grid}
        drill={(row) => inspect(summary.members.get(row))}
        profile={p.id}
        name="group_summary"
      />
    </>
  )
}

function DiffPanel({ snapshot, p, grid }: { snapshot: Snapshot; p: Profile; grid: Grid }) {
  const lang = useLanguage()
  const before = snapshot.grid
  const { common, ignored } = useMemo(
    () => alignResults(before, grid, snapshot.engine, p.engine),
    [before, grid, p.engine, snapshot.engine],
  )
  const [keys, change] = useState<number[]>(() => {
    const id = common.findIndex((c) => c.field.name.toLowerCase() === 'id')
    return id < 0 ? [] : [id]
  })
  const [filter, choose] = useState<Difference['kind']>()
  const result = useMemo(() => {
    try {
      return { value: compareResults(before, grid, common, keys) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [before, grid, common, keys, lang])
  const table = useMemo(
    () => result.value && differenceGrid(common, result.value.changes, filter),
    [result, common, filter, lang],
  )
  const counts = result.value?.counts
  return (
    <>
      <div className="analysis-bar">
        <Columns
          names={common.map((c) => c.field.name)}
          keys={keys}
          change={(k) => {
            change(k)
            choose(undefined)
          }}
          caption={tr('匹配列')}
          none={tr('按行号')}
        />
        {counts && (
          <div className="diff-choices">
            <button className={cx(!filter && 'chosen')} onClick={() => choose(undefined)}>
              {tr('所有差异')} {counts.added + counts.changed + counts.removed}
            </button>
            {(['added', 'changed', 'removed'] as const).map((kind) => (
              <button
                key={kind}
                className={cx(kind, filter === kind && 'chosen')}
                onClick={() => choose(filter === kind ? undefined : kind)}
              >
                {kind === 'added' ? tr('新增') : kind === 'removed' ? tr('已移除') : tr('已变更')}{' '}
                {counts[kind]}
              </button>
            ))}
            <span>
              {tr('相同')} {counts.same}
            </span>
          </div>
        )}
        {!keys.length && <span className="analysis-info">{tr('按查询返回顺序匹配')}</span>}
      </div>
      {(before.more || grid.more || !!ignored.length) && (
        <div className="analysis-warning" title={ignored.join(', ')}>
          {(before.more || grid.more) && tr('结果被截断，差异仅针对已加载的行。')}
          {!!ignored.length && tr('已跳过 {0} 个不匹配或二进制列。', ignored.length)}
        </div>
      )}
      {result.error ? (
        <Empty title={result.error} icon={GitCompareArrows} />
      ) : table && table.grid.rows.length ? (
        <DataGrid
          key={lang + keys.join('-') + ':' + filter}
          name="result_diff"
          grid={table.grid}
          profile={p.id}
          cellTone={table.cellTone}
        />
      ) : (
        <Empty icon={GitCompareArrows} title={filter ? tr('没有此类差异') : tr('已比对的行和列一致')} />
      )}
    </>
  )
}
export function ResultPanel({ tab, p, data }: Props) {
  const snapshots = useApp((s) => s.snapshots)
  const [selected, select] = useState('')
  const snapshot = snapshots.find((s) => s.id === selected) ?? snapshots[0]
  if (tab.show === 'group' && data?.fields.length) return <GroupPanel grid={data} p={p} />
  if (!snapshot) return <Empty title={tr('暂无固定结果')} icon={FolderSearch} />
  async function remove() {
    if (
      !(await ask({ title: tr('移除固定结果「{0}」？', snapshot.label), danger: true, accept: tr('移除') }))
    )
      return
    set((s) => ({ snapshots: s.snapshots.filter((item) => item.id !== snapshot.id) }))
    if (!get().snapshots.length) patchTab(tab.id, { show: 'data' })
  }
  async function rename() {
    const next = (await ask({ title: tr('重命名固定结果'), placeholder: snapshot.label }))?.trim()
    if (!next) return
    if (next.length > 80) return toast(tr('名称最多 80 个字符'), 'error')
    set((s) => ({
      snapshots: s.snapshots.map((item) => (item.id === snapshot.id ? { ...item, label: next } : item)),
    }))
  }
  const diff = tab.show === 'diff' && !!data?.fields.length
  return (
    <>
      <div className="analysis-bar">
        <Pin size={15} />
        <select
          className="snapshot-select"
          aria-label={tr('选择固定结果')}
          value={snapshot.id}
          onChange={(e) => select(e.target.value)}
        >
          {snapshots.map((s) => (
            <option key={s.id} value={s.id}>
              {s.connection} · {s.label} · {rowCount(s.grid.rows.length)}
              {s.grid.more ? '+' : ''} ·{' '}
              {new Date(s.created).toLocaleTimeString(language(), { hour12: false })}
            </option>
          ))}
        </select>
        <IconButton small icon={PencilLine} title={tr('重命名固定结果')} onClick={rename} />
        <IconButton small icon={Trash2} title={tr('移除固定结果')} onClick={remove} />
        {diff ? (
          <span className="analysis-info">
            → {p.name} · {rowCount(data.rows.length)}
            {data.more ? '+' : ''}
          </span>
        ) : (
          <span className="analysis-info">{tr('仅当前窗口可用，关闭后自动清除')}</span>
        )}
        <span className="grow" />
        {data?.fields.length ? (
          <Button
            small
            tone="soft"
            icon={diff ? Layers : GitCompareArrows}
            onClick={() => patchTab(tab.id, { show: diff ? 'snapshots' : 'diff' })}
          >
            {diff ? tr('查看快照') : tr('与当前结果比对')}
          </Button>
        ) : null}
      </div>
      {diff ? (
        <DiffPanel key={snapshot.id} snapshot={snapshot} grid={data} p={p} />
      ) : (
        <>
          {snapshot.grid.more && <div className="analysis-warning">{tr('结果已截断，仅保留已加载的行')}</div>}
          <DataGrid key={snapshot.id} name="pinned_result" grid={snapshot.grid} profile={p.id} />
        </>
      )}
    </>
  )
}
