import { tr } from '../../shared/i18n'
import { useEffect, useState, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  Braces,
  ChevronDown,
  CircleDot,
  Database,
  Download,
  GitBranch,
  Network,
  Play,
  Search,
  Table2,
} from 'lucide-react'
import type { GraphResult } from '../../shared/explore/types'
import { call, message } from '../api'
import { job } from '../workbench'
import { openModal, useApp, type InspectorTab } from '../state'
import { Button, cx, Empty } from '../primitives'
import { InspectorFrame } from './InspectorFrame'
import DataGrid from '../grid/DataGrid'
import GraphCanvas from './GraphCanvas'

interface Query {
  cypher: string
  parameters: string
  limit: number
}
const initial: Query = {
  cypher: 'MATCH (n)\nOPTIONAL MATCH (n)-[r]->(m)\nRETURN n, r, m LIMIT 50',
  parameters: '{}',
  limit: 200,
}
const quote = (name: string) => '`' + name.replaceAll('`', '``') + '`'

export default function GraphPane({ tab }: { tab: InspectorTab }) {
  const id = tab.profile
  const cat = useApp((s) => s.catalogs[id]),
    busy = useApp((s) => !!s.jobs[id])
  const [term, search] = useState('')
  const [query, setQuery] = useState(initial),
    [parameters, toggle] = useState(false)
  const [history, remember] = useState<Query[]>([])
  const [applied, save] = useState<Query>()
  const [result, show] = useState<GraphResult>()
  const [error, fail] = useState(''),
    [revision, revise] = useState(0)
  const [mode, setMode] = useState<'graph' | 'grid'>('graph')
  useEffect(() => {
    if (!cat) {
      show(undefined)
      save(undefined)
      remember([])
      fail('')
    }
  }, [cat])
  const hasGraph = !!result && (result.nodes.length > 0 || result.edges.length > 0)
  const changed = !!applied && JSON.stringify(query) !== JSON.stringify(applied)
  async function run(q = query, back = false) {
    if (busy || !q.cypher.trim()) return
    fail('')
    setQuery(q)
    try {
      const res = await job(id, tr('执行 Cypher'), () => call('graphQuery', { id, ...q }), tab.id)
      if (back) remember((h) => h.slice(0, -1))
      else if (applied && JSON.stringify(applied) !== JSON.stringify(q))
        remember((h) => [...h.slice(-14), applied])
      save(q)
      show(res)
      revise((n) => n + 1)
      setMode(res.nodes.length || res.edges.length ? 'graph' : 'grid')
    } catch (e) {
      fail(message(e))
    }
  }
  function shortcut(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void run()
    }
  }
  function template(sql: string, values = '{}') {
    toggle(values !== '{}')
    void run({ ...query, cypher: sql, parameters: values })
  }
  function neighbors(id: string) {
    template(
      'MATCH (n)-[r]-(m)\nWHERE elementId(n) = $id\nRETURN n, r, m LIMIT 100',
      JSON.stringify({ id }, null, 2),
    )
  }
  const lists = [
    {
      title: tr('节点标签'),
      icon: CircleDot,
      items: cat?.graph?.labels,
      query: (k: string) => `MATCH (n:${quote(k)})\nRETURN n LIMIT 50`,
    },
    {
      title: tr('关系类型'),
      icon: GitBranch,
      items: cat?.graph?.types,
      query: (k: string) => `MATCH (n)-[r:${quote(k)}]->(m)\nRETURN n, r, m LIMIT 50`,
    },
    {
      title: tr('属性键'),
      icon: Braces,
      items: cat?.graph?.properties,
      query: (k: string) =>
        `MATCH (n) WHERE n.${quote(k)} IS NOT NULL\nRETURN n, n.${quote(k)} AS value LIMIT 50`,
    },
  ]
  return (
    <InspectorFrame tab={tab}>
      <div className="explorer-body">
        <aside className="explorer-side">
          <div className="explorer-strip">
            <strong>{tr('图结构')}</strong>
            <span className="grow" />
            <Database size={14} />
          </div>
          <label className="input-icon">
            <Search size={15} />
            <input
              aria-label={tr('过滤图结构')}
              type="search"
              value={term}
              placeholder={tr('搜索标签、关系、属性')}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <div className="explorer-items">
            {lists.map(({ title, icon: Icon, items, query: build }) => {
              const visible = items?.filter((x) => x.toLowerCase().includes(term.trim().toLowerCase())) ?? []
              return (
                <details open key={title}>
                  <summary>
                    <ChevronDown size={13} />
                    {title}
                    <small>{visible.length}</small>
                  </summary>
                  {visible.map((key) => (
                    <button disabled={busy} key={key} onClick={() => template(build(key))} title={key}>
                      <Icon size={15} />
                      <span className="truncate">{key}</span>
                    </button>
                  ))}
                </details>
              )
            })}
          </div>
        </aside>
        <section className="explorer-main">
          <div className="explorer-conditions">
            <div className="explorer-strip">
              <Button
                small
                tone="ghost"
                icon={ArrowLeft}
                title={tr('重新查询上一次结果')}
                disabled={busy || !history.length}
                onClick={() => run(history.at(-1), true)}
              >
                {tr('返回')}
              </Button>
              <strong>Cypher</strong>
              <span className="grow" />
              <Button
                small
                tone={parameters ? 'soft' : 'ghost'}
                icon={Braces}
                onClick={() => toggle(!parameters)}
                aria-expanded={parameters}
              >
                {tr('参数')}
                {query.parameters.trim() !== '{}' ? ' •' : ''}
              </Button>
              <select
                aria-label={tr('结果行数上限')}
                disabled={busy}
                value={query.limit}
                onChange={(e) => setQuery({ ...query, limit: Number(e.target.value) })}
              >
                {[50, 100, 200, 500, 1000].map((n) => (
                  <option key={n} value={n}>
                    {n} {tr('行')}
                  </option>
                ))}
              </select>
              <Button
                small
                icon={Play}
                tone="primary"
                title={tr('运行 Cypher · Ctrl + Enter')}
                disabled={busy || !query.cypher.trim()}
                onClick={() => run()}
              >
                {tr('运行')}
              </Button>
            </div>
            <div className={cx('graph-edit', parameters && 'with-params')}>
              <textarea
                className="query-code"
                aria-label={tr('Cypher 查询')}
                maxLength={65536}
                spellCheck={false}
                value={query.cypher}
                onChange={(e) => setQuery({ ...query, cypher: e.target.value })}
                onKeyDown={shortcut}
              />
              {parameters && (
                <textarea
                  className="query-code"
                  aria-label={tr('Cypher 参数 JSON')}
                  maxLength={65536}
                  spellCheck={false}
                  value={query.parameters}
                  onChange={(e) => setQuery({ ...query, parameters: e.target.value })}
                  onKeyDown={shortcut}
                />
              )}
            </div>
          </div>
          {error && (
            <p role="alert" className="inline-error">
              {error}
            </p>
          )}
          {!result ? (
            <Empty icon={Network} title={tr('从一个节点开始')}>
              {tr('运行查询，或选择左侧标签和关系查看示例。')}
              <small>{tr('Ctrl + Enter 执行 · 仅支持只读 Cypher')}</small>
            </Empty>
          ) : (
            <>
              <div className="explorer-strip result-tools">
                <div className="segment">
                  <button
                    className={cx(mode === 'graph' && 'active')}
                    disabled={!hasGraph}
                    onClick={() => setMode('graph')}
                  >
                    <Network size={14} />
                    {tr('关系图')}
                  </button>
                  <button className={cx(mode === 'grid' && 'active')} onClick={() => setMode('grid')}>
                    <Table2 size={14} />
                    {tr('表格')}
                  </button>
                </div>
                <small>
                  {result.grid.more ? tr('前 ') : ''}
                  {result.grid.rows.length} {tr('行 · ')}
                  {result.duration} ms
                </small>
                {(changed || error) && (
                  <small className="changed-query">{error ? tr('上次成功的结果') : tr('查询已更改')}</small>
                )}
                <span className="grow" />
                <Button
                  small
                  icon={Download}
                  tone="ghost"
                  disabled={!result.grid.rows.length || busy || changed || !!error}
                  onClick={() =>
                    openModal({
                      kind: 'export',
                      profile: id,
                      fields: result.grid.fields,
                      rows: result.grid.rows,
                      name: 'cypher_result',
                    })
                  }
                >
                  {tr('导出结果')}
                </Button>
              </div>
              {mode === 'graph' ? (
                <>
                  <GraphCanvas key={revision} result={result} neighbors={neighbors} busy={busy} />
                  <div className="explorer-strip explorer-bottom">
                    <small>
                      {result.nodes.length} {tr('个节点 · ')}
                      {result.edges.length} {tr('条关系')}
                      {result.clipped ? tr(' · 图形已截取，请查看表格') : ''}
                    </small>
                    <span className="grow" />
                    <small>{tr('选择节点或连线查看属性')}</small>
                  </div>
                </>
              ) : (
                <DataGrid grid={result.grid} name="cypher_result" key={revision} profile={id} />
              )}
            </>
          )}
        </section>
      </div>
    </InspectorFrame>
  )
}
