import { sourceId, targetLabel, targetPath } from '../../shared/connections/connectionScope'
import { tr, shortcut, rowCount } from '../../shared/i18n'
import { ResultMenu, ResultPanel } from './results/ResultTools'
import { PlanPane } from './results/PlanPane'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlignLeft,
  ChartColumn,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  CircleX,
  Clock3,
  Copy,
  Database,
  Ellipsis,
  FileCode2,
  EyeOff,
  FileOutput,
  History,
  KeyRound,
  ListTree,
  LoaderCircle,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Play,
  Plug,
  Save,
  Search,
  Square,
  SquareTerminal,
  Table2,
  TableProperties,
  Timer,
  Undo2,
} from 'lucide-react'
import type { Profile, QueryResult } from '../../shared/model'
import {
  isNonSql,
  engineNames,
  environments,
  isFileEngine,
  hasSchemas,
  canSwitchDatabase,
} from '../../shared/model'
import { isNumeric } from '../../shared/sql/statements'
import { Button, cx, drag, Elapsed, Empty, EngineIcon, IconButton, MenuButton } from '../primitives'
import { copyText, get, patchTab, popup, prefs, profileBy, set, type ScriptTab, useApp } from '../state'
import {
  cancel,
  connect,
  downloadScript,
  openTemporary,
  runQuery,
  saveScript,
  switchSource,
  transaction,
} from '../workbench'
import { prettyMs } from '../api'
import { resultSource } from './analysis'
import { formatSql } from './SqlEditor'
import SqlEditor from './SqlEditor'
import DataGrid from '../grid/DataGrid'
import { editor } from './editorBridge'
import { openSearchPanel } from '@codemirror/search'

export function SourcePicker({ p, tab }: { p: Profile; tab?: ScriptTab }) {
  const profiles = useApp((s) => s.profiles),
    cats = useApp((s) => s.catalogs)
  const connected = !!cats[p.id]
  const root = profileBy(sourceId(p.id)) ?? p
  const browsable = useApp((s) => !!s.sourceTrees[root.id])
  const switching = tab?.switchingTo && profileBy(tab.switchingTo)
  if (switching) {
    const label = tr('正在切换到 {0}', targetLabel(switching))
    return (
      <div className="source-picker muted" role="status" aria-busy="true" title={label}>
        <LoaderCircle className="spin" size={14} />
        <span className="truncate">{label}</span>
      </div>
    )
  }
  const btn = (
    <>
      <EngineIcon engine={p.engine} size={16} />
      <span className="truncate">{tab?.detached ? tr('请选择连接') : root.name}</span>
      <i className={cx('dot', connected && 'online')} />
    </>
  )
  const scope =
    p.engine === 'prometheus'
      ? (p.host.includes(':') ? '[' + p.host + ']' : p.host) +
        ':' +
        p.port +
        (p.database === '/' ? '' : p.database)
      : p.database
  const title =
    engineNames[p.engine] +
    ' · ' +
    environments[p.env] +
    ' / ' +
    (scope || '') +
    (hasSchemas(p.engine) ? ' / ' + p.schema : '') +
    (connected ? '' : tr(' · 未连接'))
  return (
    <div className={canSwitchDatabase(p.engine) ? 'source-picker postgres-source' : 'source-picker'}>
      {tab ? (
        <MenuButton
          title={tr('选择连接 · ') + title}
          tone="ghost"
          items={[
            ...profiles
              .filter((x) => !isNonSql(x.engine))
              .map((x) => ({
                text: x.name,
                checked: !tab.detached && x.id === root.id,
                icon: Database,
                key: engineNames[x.engine],
                run: () =>
                  !tab.detached && x.id === root.id && browsable
                    ? set({ modal: { kind: 'sibling', profile: p.id, tab: tab.id } })
                    : switchSource(tab, x.id),
              })),
            null,
            { text: tr('新建连接…'), icon: Plug, run: () => set({ modal: { kind: 'connection' } }) },
          ]}
        >
          {btn}
        </MenuButton>
      ) : (
        <div className="source-label" title={title}>
          {btn}
        </div>
      )}
      {!tab?.detached && p.env === 'prod' && <b className="prod-tag">{tr('生产')}</b>}
      {p.readOnly && <LockKeyhole size={14} />}
      {!tab?.detached && (connected || browsable) && canSwitchDatabase(p.engine) && (
        <button
          className="source-schema"
          title={
            (hasSchemas(p.engine) && p.engine !== 'oracle'
              ? tr('选择数据库或架构') + ' · '
              : p.engine === 'oracle'
                ? tr('打开其他架构 · ')
                : tr('打开其他数据库 · ')) +
            p.database +
            (hasSchemas(p.engine) ? ' / ' + p.schema : '')
          }
          onClick={() => set({ modal: { kind: 'sibling', profile: p.id, tab: tab?.id } })}
        >
          <span>/</span>
          <span className="truncate">
            {p.database}
            {hasSchemas(p.engine) ? ' / ' + p.schema : ''}
          </span>
          <ChevronDown size={12} />
        </button>
      )}
      {!connected && !browsable && canSwitchDatabase(p.engine) && (
        <span className="source-schema truncate" title={title}>
          {targetPath(p)}
        </span>
      )}
      {connected && !canSwitchDatabase(p.engine) && !isFileEngine(p.engine) && (
        <span className="source-schema truncate" title={scope}>
          <span>/</span>
          {scope}
        </span>
      )}
      {!tab?.detached && connected && isFileEngine(p.engine) && !canSwitchDatabase(p.engine) && (
        <span className="source-schema truncate" title={cats[p.id]?.schema}>
          <span>/</span>
          {cats[p.id]?.schema}
        </span>
      )}
      {!tab?.detached && !connected && !browsable && (
        <Button tone="soft" small onClick={() => connect(p.id)}>
          {tr('连接')}
        </Button>
      )}
    </div>
  )
}
export function TxButtons({ p }: { p: Profile }) {
  const tx = useApp((s) => s.tx[p.id]),
    failed = useApp((s) => s.catalogs[p.id]?.needsRollback),
    busy = useApp((s) => !!s.jobs[p.id]),
    connected = useApp((s) => !!s.catalogs[p.id])
  if (p.readOnly) return <span className="muted toolbar-caption">{tr('只读模式')}</span>
  if (!connected) return null
  if (tx)
    return (
      <div className="tx-actions">
        <span className="warning">
          <KeyRound size={13} />
          {failed ? tr('需回滚') : tr('事务中')}
        </span>
        <Button
          small
          tone="soft"
          disabled={busy || failed}
          icon={Check}
          onClick={() => transaction(p.id, 'commit')}
        >
          {tr('提交事务')}
        </Button>
        <Button small tone="ghost" disabled={busy} icon={Undo2} onClick={() => transaction(p.id, 'rollback')}>
          {tr('回滚')}
        </Button>
      </div>
    )
  return (
    <MenuButton
      small
      tone="ghost"
      className="tx-menu"
      align="right"
      title={tr('事务模式')}
      disabled={busy}
      items={[
        { text: tr('自动提交'), checked: true },
        { text: tr('开启手动事务'), icon: KeyRound, run: () => transaction(p.id, 'begin') },
      ]}
    >
      {tr('自动提交')}
    </MenuButton>
  )
}
function Toolbar({ tab, p }: { tab: ScriptTab; p: Profile }) {
  const job = useApp((s) => s.jobs[p.id]),
    mode = useApp((s) => s.mode)
  return (
    <div className="toolbar sql-toolbar">
      <div className="run-button">
        <Button
          icon={Play}
          tone="primary"
          disabled={!!job || !!tab.switchingTo || !!tab.detached}
          title={tr('执行当前语句或选中片段  Ctrl+Enter')}
          onClick={() => runQuery()}
        >
          {tr('运行')}
        </Button>
        <Button
          tone="primary"
          disabled={!!job || !!tab.switchingTo || !!tab.detached}
          icon={ChevronDown}
          size={13}
          title={tr('执行选项')}
          onClick={(e) =>
            popup(e.currentTarget, [
              {
                text: tr('运行当前或选中 SQL'),
                key: shortcut('Ctrl Enter'),
                icon: Play,
                run: () => runQuery(),
              },
              {
                text: tr('运行全部语句'),
                key: shortcut('Ctrl Shift Enter'),
                icon: FileCode2,
                run: () => runQuery('all'),
              },
              {
                text: tr('查看执行计划'),
                key: shortcut('Ctrl Alt E'),
                icon: ListTree,
                run: () => runQuery('explain'),
              },
            ])
          }
        />
      </div>
      <IconButton
        icon={Square}
        disabled={!job}
        title={tr('停止执行  Ctrl+Break')}
        className="stop-btn"
        onClick={() => cancel(p.id)}
      />
      <span className="sep" />
      <Button
        icon={ListTree}
        className="adaptive"
        tone="ghost"
        aria-label={tr('解释')}
        title={tr('查看执行计划  Ctrl+Alt+E')}
        disabled={!!job || !!tab.switchingTo || !!tab.detached}
        onClick={() => runQuery('explain')}
      >
        <span>{tr('解释')}</span>
      </Button>
      <Button
        icon={AlignLeft}
        className="adaptive"
        tone="ghost"
        aria-label={tr('格式化')}
        title={tr('格式化 SQL  Ctrl+Alt+L')}
        onClick={formatSql}
      >
        <span>{tr('格式化')}</span>
      </Button>
      <IconButton
        icon={Save}
        title={tr('保存到脚本库  Ctrl+S')}
        disabled={!!tab.switchingTo}
        onClick={() => saveScript(tab)}
      />
      <span className="sep" />
      <SourcePicker p={p} tab={tab} />
      <span className="grow" />
      {!tab.switchingTo && !tab.detached && <TxButtons p={p} />}
      <IconButton
        icon={mode === 'editor' ? Minimize2 : Maximize2}
        title={mode === 'editor' ? tr('恢复分栏') : tr('最大化编辑区')}
        onClick={() => set({ mode: mode === 'editor' ? 'split' : 'editor' })}
      />
      <MenuButton
        tone="ghost"
        icon={Ellipsis}
        title={tr('更多编辑器操作')}
        align="right"
        items={[
          {
            text: tr('运行所有语句'),
            icon: Play,
            disabled: !!tab.switchingTo || !!tab.detached,
            run: () => runQuery('all'),
          },
          {
            text: tr('查找与替换'),
            icon: Search,
            key: shortcut('Ctrl F'),
            run: () => editor.current && openSearchPanel(editor.current),
          },
          { text: tr('自动换行'), checked: get().prefs.wrap, run: () => prefs({ wrap: !get().prefs.wrap }) },
          null,
          {
            text: tr('个人 SQL 模板'),
            icon: FileCode2,
            run: () => set({ modal: { kind: 'templates', tab: tab.id } }),
          },
          { text: tr('另存为脚本…'), icon: Save, run: () => saveScript(tab, true) },
          { text: tr('下载 .sql 文件'), icon: FileOutput, run: () => downloadScript(tab) },
          null,
          { text: tr('新建临时查询'), icon: EyeOff, run: () => openTemporary(tab.profile) },
          { text: tr('查询历史'), icon: History, run: () => set({ pane: 'history', hideSide: false }) },
          { text: tr('执行偏好…'), icon: Timer, run: () => set({ modal: { kind: 'settings' } }) },
        ]}
      />
    </div>
  )
}
function Logs({ tab }: { tab: ScriptTab }) {
  return (
    <div className="logs">
      {tab.result?.map((r, i) => (
        <div
          className={cx('log-entry', !!r.error && 'error', !!(r.warningCount || r.notice) && 'has-warning')}
          key={i}
        >
          <div>
            {r.error ? (
              <CircleX size={16} />
            ) : r.warningCount || r.notice ? (
              <CircleAlert size={16} />
            ) : (
              <CheckCircle2 size={16} />
            )}
            <strong>
              {i + 1}.{' '}
              {r.error
                ? tr('执行失败')
                : r.fields.length
                  ? tr('返回 ') + rowCount(r.rows.length)
                  : tr('执行成功，影响 ') + rowCount(r.affected)}
            </strong>
            <span>{prettyMs(r.duration)}</span>
            <span className="grow" />
            {r.fields.length > 0 && (
              <Button
                small
                tone="ghost"
                icon={Table2}
                onClick={() => patchTab(tab.id, { show: 'data', resultIndex: i })}
              >
                {tr('查看结果')}
              </Button>
            )}
            <IconButton small title={tr('复制 SQL')} icon={Copy} onClick={() => copyText(r.sql)} />
          </div>
          {r.error && <p>{r.error}</p>}
          {r.notice && <p className="warning">{r.notice}</p>}
          {!!r.warningCount && (
            <p className="warning">
              {tr('数据库返回 ')}
              {r.warningCount} {tr('条警告或提示。请核对写入结果。')}
              {i === tab.result!.length - 1 && tr('可在当前连接立即执行 SHOW WARNINGS 查看详情。')}
            </p>
          )}
          <pre>{r.sql}</pre>
        </div>
      ))}
    </div>
  )
}
function Chart({ grid, tab }: { grid: QueryResult; tab: ScriptTab }) {
  const numeric = grid.fields
    .map((f, i) => ({ f, i }))
    .filter(({ f, i }) => isNumeric(f.type) || typeof grid.rows[0]?.[i] === 'number')
  const [x, setX] = useState(
    Math.max(
      0,
      grid.fields.findIndex((f) => !isNumeric(f.type)),
    ),
  )
  const [y, setY] = useState(numeric.at(-1)?.i ?? 0)
  const [group, groupBy] = useState<'none' | 'sum' | 'count'>('none')
  const data: { name: string; v: number }[] = []
  const map = new Map<string, number>()
  grid.rows.forEach((row) => {
    const name = String(row[x] ?? 'NULL'),
      v = Number(row[y])
    if (group === 'none') {
      if (Number.isFinite(v) && data.length < 60) data.push({ name, v })
    } else map.set(name, (map.get(name) || 0) + (group === 'sum' ? (Number.isFinite(v) ? v : 0) : 1))
  })
  if (group !== 'none')
    data.push(
      ...[...map.entries()]
        .map(([name, v]) => ({ name, v }))
        .sort((a, b) => b.v - a.v)
        .slice(0, 60),
    )
  const max = Math.max(...data.map((d) => Math.abs(d.v)), 1)
  return (
    <div className="chart-pane">
      <div className="chart-options">
        <label>
          {tr('分类')}
          <select aria-label={tr('分类')} value={x} onChange={(e) => setX(+e.target.value)}>
            {grid.fields.map((f, i) => (
              <option value={i} key={i}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('数值')}
          <select
            aria-label={tr('数值')}
            value={y}
            disabled={group === 'count'}
            onChange={(e) => setY(+e.target.value)}
          >
            {numeric.map(({ f, i }) => (
              <option key={i} value={i}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('汇总')}
          <select
            aria-label={tr('汇总')}
            value={group}
            onChange={(e) => groupBy(e.target.value as typeof group)}
          >
            <option value="none">{tr('原始值')}</option>
            <option value="sum">{tr('按分类求和')}</option>
            <option value="count">{tr('按分类计数')}</option>
          </select>
        </label>
        <span className="muted">{tr('最多显示 60 项')}</span>
        <Button
          small
          icon={Save}
          disabled={!data.length || !!tab.temporary}
          onClick={() =>
            set({
              modal: {
                kind: 'report',
                title: tab.title,
                share: false,
                chart: 'bar',
                grid: {
                  fields: [
                    { name: grid.fields[x]?.name || tr('分类'), type: 'text' },
                    {
                      name: group === 'count' ? tr('计数') : grid.fields[y]?.name || tr('数值'),
                      type: 'number',
                    },
                  ],
                  rows: data.map((d) => [d.name, d.v]),
                  affected: 0,
                  more: grid.more || (group === 'none' ? grid.rows.length : map.size) > data.length,
                },
              },
            })
          }
        >
          {tr('保存图表')}
        </Button>
      </div>
      {data.length ? (
        <div className="bars">
          {data.map((d, i) => (
            <div className="bar" key={i}>
              <span className="truncate" title={d.name}>
                {d.name}
              </span>
              <span>
                <i
                  style={{
                    width: (Math.abs(d.v) / max) * 100 + '%',
                    background: d.v < 0 ? 'var(--red)' : undefined,
                  }}
                />
              </span>
              <b>{d.v.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</b>
            </div>
          ))}
        </div>
      ) : (
        <Empty
          icon={ChartColumn}
          title={tr('没有数值列')}
          description={tr('选择按分类计数，或运行含数值列的查询。')}
        />
      )}
    </div>
  )
}
function Results({ tab, p }: { tab: ScriptTab; p: Profile }) {
  const mode = useApp((s) => s.mode),
    job = useApp((s) => s.jobs[p.id])
  const data = tab.result?.[tab.resultIndex]
  const running = job?.tab === tab.id
  const warnings = tab.result?.reduce((n, r) => n + (r.warningCount ?? 0) + Number(!!r.notice), 0) ?? 0
  const grids = tab.result?.filter((r) => r.fields.length) ?? []
  const source = useMemo(
    () => resultSource(data?.sql ?? '', p.engine, p.schema || p.database),
    [data?.sql, p.engine, p.schema, p.database],
  )
  return (
    <div className="results">
      <div className="result-tabs">
        <div className="result-nav">
          {data?.explained && (
            <button
              className={cx(tab.show === 'plan' && 'active')}
              onClick={() => patchTab(tab.id, { show: 'plan' })}
            >
              <ListTree size={15} />
              {tr('执行计划')}
            </button>
          )}
          {(grids.length ? tab.result! : [undefined]).map((r, i) => {
            if (r && !r.fields.length) return null
            return (
              <button
                key={i}
                className={cx(tab.show === 'data' && (!r || tab.resultIndex === i) && 'active')}
                onClick={() => patchTab(tab.id, { show: 'data', resultIndex: i })}
              >
                <Table2 size={15} />
                {grids.length > 1 ? tr('结果 ') + (i + 1) : tr('结果集')}
                {r && (
                  <b>
                    {r.rows.length}
                    {r.more ? '+' : ''}
                  </b>
                )}
              </button>
            )
          })}
          <button
            className={cx(tab.show === 'chart' && 'active')}
            disabled={!grids.length}
            onClick={() =>
              patchTab(tab.id, {
                show: 'chart',
                resultIndex: data?.fields.length
                  ? tab.resultIndex
                  : tab.result!.findIndex((r) => r.fields.length > 0),
              })
            }
          >
            <ChartColumn size={15} />
            {tr('图表')}
          </button>
          <button
            className={cx(tab.show === 'log' && 'active')}
            onClick={() => patchTab(tab.id, { show: 'log' })}
          >
            <SquareTerminal size={15} />
            {tr('执行日志')}
            {tab.result?.some((r) => r.error) && <i className="dot fail" />}
            {warnings > 0 && (
              <span className="warning" title={tr('数据库警告或提示')}>
                <CircleAlert size={13} /> {warnings}
              </span>
            )}
          </button>
        </div>
        <span className="grow" />
        {running ? (
          <span className="run-stat">
            <Timer size={14} />
            {job.action} <Elapsed start={job.start} />
          </span>
        ) : (
          data && (
            <span className="run-stat" title={data.notice}>
              {data.error ? (
                <CircleAlert size={14} className="danger-text" />
              ) : data.warningCount || data.notice ? (
                <CircleAlert size={14} className="warning" />
              ) : (
                <CheckCircle2 size={14} className="green" />
              )}
              {data.error
                ? tr('执行失败')
                : data.notice
                  ? tr('精度提示')
                  : data.warningCount
                    ? tr('执行有警告')
                    : tr('执行成功')}
              <i /> <Clock3 size={13} />
              {prettyMs(data.duration)}
            </span>
          )
        )}
        <ResultMenu tab={tab} p={p} data={data} />
        <IconButton
          small
          icon={mode === 'result' ? Minimize2 : Maximize2}
          title={mode === 'result' ? tr('恢复分栏') : tr('最大化结果集')}
          onClick={() => set({ mode: mode === 'result' ? 'split' : 'result' })}
        />
      </div>
      {data?.notice && tab.show !== 'log' && tab.show !== 'snapshots' && (
        <div role="status" className="result-notice warning">
          {data.notice}
        </div>
      )}
      {tab.show === 'snapshots' || (data?.fields.length && (tab.show === 'diff' || tab.show === 'group')) ? (
        <ResultPanel key={tab.time + '-' + tab.resultIndex} tab={tab} p={p} data={data} />
      ) : !data ? (
        <Empty
          title={running ? tr('正在执行查询…') : tr('运行 SQL 查看结果')}
          icon={TableProperties}
          description={running ? '' : tr('Ctrl + Enter 执行当前语句，Ctrl + Shift + Enter 执行全部')}
        />
      ) : tab.show === 'log' || !data.fields.length ? (
        <Logs tab={tab} />
      ) : tab.show === 'plan' && data.explained ? (
        <PlanPane key={tab.time} grid={data} engine={p.engine} profile={p.id} />
      ) : tab.show === 'chart' ? (
        <Chart grid={data} tab={tab} key={tab.time + '-' + tab.resultIndex} />
      ) : (
        <DataGrid
          key={tab.time + '-' + tab.resultIndex}
          grid={data}
          profile={tab.profile}
          name={source?.name || 'query_result'}
          schema={
            source?.schema ??
            (p.engine === 'postgres' &&
            source &&
            data.fields.some((field) => field.origin?.table === source.name)
              ? p.schema
              : undefined)
          }
        />
      )}
      {running && <div className="loading-line" />}
    </div>
  )
}
export function QueryPane({ tab }: { tab: ScriptTab }) {
  const p = profileBy(tab.profile)!
  const defaultSchema = useApp((s) => s.catalogs[tab.profile]?.defaultSchema)
  const mode = useApp((s) => s.mode),
    split = useApp((s) => s.prefs.split)
  const area = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState(split)
  useEffect(() => setRatio(split), [split])
  return (
    <div className="query-pane">
      {mode !== 'result' && <Toolbar tab={tab} p={p} />}
      {tab.detached && <div className="schema-notice">{tr('原连接已变更或移除，请重新选择查询连接。')}</div>}
      {tab.temporary && (
        <div className="temporary-notice" role="status">
          <EyeOff size={14} />
          <strong>
            {tab.temporary === 'credentials' ? tr('检测到疑似凭据，已切换到临时查询') : tr('临时查询')}
          </strong>
          <span>{tr('不自动保存草稿或查询历史，关闭标签后无法恢复。')}</span>
        </div>
      )}
      {mode !== 'result' && p.engine === 'sqlserver' && defaultSchema && p.schema !== defaultSchema && (
        <div className="schema-notice">
          {tr(
            '账号默认架构为「{0}」。手写 SQL 请使用「{1}」限定当前架构。',
            defaultSchema,
            '[' + p.schema.replaceAll(']', ']]') + '].[…]',
          )}
        </div>
      )}
      <div className={'split-area ' + mode} ref={area}>
        <div
          className="editor-wrap"
          style={{ height: mode === 'editor' ? '100%' : mode === 'result' ? 0 : ratio + '%' }}
        >
          <SqlEditor tab={tab} />
        </div>
        {mode === 'split' && (
          <div
            className="horizontal-splitter"
            title={tr('拖动调整区域高度，双击还原')}
            onDoubleClick={() => prefs({ split: 42 })}
            onPointerDown={(e) => {
              const h = area.current?.clientHeight || 650
              const wrap = area.current?.querySelector<HTMLElement>('.editor-wrap')
              // Use the actual split when an open inspector limits the editor height.
              const start = wrap ? (wrap.getBoundingClientRect().height * 100) / h : ratio
              const reserve = wrap
                ? parseFloat(getComputedStyle(wrap).getPropertyValue('--result-reserve'))
                : 0
              const max = Math.min(78, 100 - ((reserve || 0) * 100) / h)
              if (max <= 18) return
              let value = ratio
              drag(
                e,
                (_, y) => {
                  const next = Math.max(18, Math.min(max, start + (y * 100) / h))
                  if (Math.abs(next - start) < 0.01) value = ratio
                  else value = next
                  setRatio(value)
                },
                () => prefs({ split: value }),
                'row-resize',
              )
            }}
          >
            <i />
          </div>
        )}
        {mode !== 'editor' && <Results tab={tab} p={p} />}
      </div>
    </div>
  )
}
