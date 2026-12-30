import { useEffect, useMemo, useState } from 'react'
import { Eye, FileCode2, Link2, Search, SquareTerminal } from 'lucide-react'
import { tr } from '../../shared/i18n'
import { sourceId, targetId, targetLabel } from '../../shared/connections/connectionScope'
import { activeTab, catalogBy, dismiss, get, profileBy, patchTab, sessionKey, toast, useApp } from '../state'
import { Button, Modal, Spinner } from '../primitives'
import { activate, openSql, openTable, refresh } from '../workbench'
import { supportsViewUsage, type ViewNode } from '../../shared/model'
import { nodeKey } from '../../shared/catalog/viewPaths'
import { selectedSchemas } from './catalogTree'
import { call, message } from '../api'
import { catalogReads } from './catalogReads'
import { searchUsages, viewUsages, usageLimit, type ReferenceDocument, type Usage } from './usageScan'

type ViewReport = NonNullable<Awaited<ReturnType<typeof viewUsages>>>
type Views = ViewReport | 'loading' | 'transaction' | { error: string } | undefined
function viewStatus(views: Views) {
  if (!views) return ''
  if (views === 'loading') return tr('正在检查视图…')
  if (views === 'transaction') return tr('事务中未检查视图')
  if ('error' in views) return tr('未能检查视图')
  const indirect = views.matches.filter((path) => path.length > 1).length
  return (
    (views.mode === 'catalog'
      ? tr('依赖视图 {0}', views.matches.length)
      : tr('可能引用的视图 {0}', views.matches.length)) +
    (indirect ? ' ' + tr('（间接 {0}）', indirect) : '') +
    (views.partial ? ' · ' + tr('部分视图未检查') : '')
  )
}
type Summary = NonNullable<Awaited<ReturnType<typeof searchUsages>>>
export function useTableUsages(id: string, table?: string) {
  const tabs = useApp((s) => s.tabs)
  const library = useApp((s) => s.library)
  const catalog = useApp((s) => catalogBy(id, s))
  const profiles = useApp((s) => s.profiles)
  const target = useMemo(() => profileBy(id), [id, profiles])
  const foreign = useMemo(
    () =>
      table
        ? (catalog?.tables.flatMap((t) =>
            t.refs.filter((r) => r.table === table).map((r) => ({ ...r, from: t.name })),
          ) ?? [])
        : [],
    [table, catalog],
  )
  const [views, setViews] = useState<Views>()
  const visible = useApp((s) =>
    target?.engine === 'postgres'
      ? s.sourceTrees[sourceId(id)]?.branches.get(target.database)?.shown
      : undefined,
  )
  const transaction = useApp((s) => !!s.tx[id])
  useEffect(() => {
    setViews(undefined)
    if (!table || !catalog || !target || !supportsViewUsage(target.engine)) return
    const names = new Set(catalog.tables.filter((t) => t.kind === 'view').map((t) => t.name))
    if (!names.size && target.engine !== 'postgres') return
    if (transaction) {
      setViews('transaction')
      return
    }
    let canceled = false
    setViews('loading')
    const timer = setTimeout(() => {
      void catalogReads
        .run(id, target.database, async () => {
          if (canceled) return
          const filter =
            target.engine === 'postgres'
              ? (visible ?? selectedSchemas(sourceId(id), target.database))
              : undefined
          return call('viewUsage', { id, table, trace: true, schemas: filter ? [...filter] : undefined })
        })
        .then((data) =>
          data && !canceled
            ? viewUsages(target, { name: table, catalog: catalog.catalog }, data, names, () => canceled)
            : undefined,
        )
        .then((result) => {
          if (result && !canceled) setViews(result)
        })
        .catch((error) => {
          if (!canceled) setViews({ error: message(error) })
        })
    }, 0)
    return () => {
      canceled = true
      clearTimeout(timer)
    }
  }, [id, table, target, catalog, transaction, visible])
  const [summary, setSummary] = useState<Summary>()
  useEffect(() => {
    setSummary(undefined)
    if (!table || !target) return
    let canceled = false
    const docs: ReferenceDocument[] = []
    const origin = (key: string) => {
      const p = profileBy(key)
      const schema = catalogBy(key)?.defaultSchema
      return p?.engine === 'sqlserver' && schema ? { ...p, schema } : p
    }
    const open = new Set<string>()
    for (const tab of tabs) {
      if (tab.kind !== 'sql') continue
      if (tab.script) open.add(tab.script.id)
      if (sourceId(tab.profile) !== sourceId(id)) continue
      const profile = origin(tab.profile)
      if (profile) docs.push({ profile, tab: tab.id, title: tab.title, sql: tab.sql })
    }
    for (const item of library) {
      if (!item.profileId || open.has(item.id) || sourceId(item.profileId) !== sourceId(id)) continue
      const profile = origin(sessionKey(item.profileId))
      if (profile) docs.push({ profile, script: item.id, title: item.name, sql: item.sql })
    }
    const timer = setTimeout(() => {
      void searchUsages(target, { name: table, catalog: catalog?.catalog }, docs, () => canceled).then(
        (report) => {
          if (!canceled) setSummary(report)
        },
      )
    }, 0)
    return () => {
      canceled = true
      clearTimeout(timer)
    }
  }, [tabs, library, table, id, target, catalog])
  return { target, foreign, summary, views }
}
export function usageSummary(summary: Summary, count: number, views: Views) {
  return (
    tr('{0} 处 SQL 引用 · {1} 个外键字段', summary.matches.length, count) +
    (views ? ' · ' + viewStatus(views) : '') +
    (summary.more ? ' · ' + tr('仅显示前 {0} 项，请缩小范围', usageLimit) : '') +
    (summary.skipped ? ' · ' + tr('{0} 份超长 SQL 已跳过', summary.skipped) : '')
  )
}
function jump({ doc, from, to }: Usage) {
  dismiss()
  if (doc.tab) activate(doc.tab)
  else {
    const script = get().library.find((s) => s.id === doc.script)
    if (
      !script ||
      script.sql !== doc.sql ||
      !script.profileId ||
      sessionKey(script.profileId) !== doc.profile.id
    )
      return toast(tr('脚本已改变，请重新查找引用。'), 'info')
    openSql(script.sql, doc.profile.id, script.name.replace(/\.sql$/i, '') + '.sql', script)
  }
  const tab = activeTab()
  if (tab?.kind === 'sql' && tab.sql === doc.sql && tab.profile === doc.profile.id)
    patchTab(tab.id, { reveal: { from, to } })
  else toast(tr('脚本已改变，请重新查找引用。'), 'info')
}
export function TableUsagesDialog({ profile, table }: { profile: string; table: string }) {
  const { target, summary, foreign, views } = useTableUsages(profile, table)
  const [filter, setFilter] = useState('')
  const [indirect, onlyIndirect] = useState(false)
  const report = views && typeof views === 'object' && 'matches' in views ? views : undefined
  const count = report?.matches.filter((p) => p.length > 1).length ?? 0
  const trace = indirect && count > 0
  const qualify = (v: ViewNode) => (target?.engine === 'postgres' ? v.schema + ' / ' + v.name : v.name)
  const goView = async (v: ViewNode) => {
    const source = profileBy(sourceId(profile))
    if (!source || !target) return
    const id = source.engine === 'postgres' ? targetId(source, target.database, v.schema) : profile
    dismiss()
    const catalog = get().catalogs[id]
    if (catalog && !catalog.tables.some((t) => t.name === v.name && t.kind === 'view')) await refresh(id)
    await openTable(id, v.name, 'ddl')
  }
  const q = filter.trim().toLowerCase()
  const matches = trace
    ? []
    : (summary?.matches.filter(
        (m) => !q || [m.doc.title, m.before + m.text + m.after].some((x) => x.toLowerCase().includes(q)),
      ) ?? [])
  const usedBy =
    report?.matches.filter(
      (path) => (!trace || path.length > 1) && (!q || path.some((v) => qualify(v).toLowerCase().includes(q))),
    ) ?? []
  const incoming = trace
    ? []
    : foreign.filter((f) => !q || [f.from, f.column, f.target].some((s) => s.toLowerCase().includes(q)))
  return (
    <Modal
      title={tr('查找表引用') + ' · ' + table}
      width={785}
      icon={Search}
      css="table-usages"
      footer={
        <>
          <small className="muted">
            {tr('检查打开的查询、绑定脚本和本架构外键。')}
            {target &&
              supportsViewUsage(target.engine) &&
              (target.engine === 'postgres'
                ? tr('视图覆盖本库可见架构，展示一条最短路径。')
                : tr('视图限本架构，按 SQL 推断时可能遗漏。'))}
          </small>
          <Button onClick={dismiss}>{tr('关闭')}</Button>
        </>
      }
    >
      <div className="usage-summary">
        <b title={target && targetLabel(target)}>{target && targetLabel(target)}</b>
        {summary ? <span>{usageSummary(summary, foreign.length, views)}</span> : <Spinner />}
      </div>
      {views && typeof views === 'object' && 'error' in views && (
        <small className="danger-text">{views.error}</small>
      )}
      <div className="usage-search">
        <input
          autoFocus
          type="search"
          placeholder={tr('筛选脚本名、表名或 SQL 片段')}
          aria-label={tr('筛选引用')}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {!!count && (
          <Button
            small
            tone={trace ? 'soft' : 'ghost'}
            aria-pressed={trace}
            onClick={() => onlyIndirect(!indirect)}
          >
            {tr('只看间接依赖')} · {count}
          </Button>
        )}
      </div>
      {summary && views !== 'loading' && !matches.length && !incoming.length && !usedBy.length ? (
        <p className="usage-empty muted">{tr('在当前范围内没有找到引用。')}</p>
      ) : (
        <div className="usage-list">
          {matches.map((item, i) => {
            const { doc, line, before, text, after } = item
            const Icon = doc.tab ? SquareTerminal : FileCode2
            return (
              <button
                className="usage-item"
                key={i}
                title={targetLabel(doc.profile)}
                onClick={() => jump(item)}
              >
                <Icon size={16} />
                <span>
                  <b>{doc.title}</b> · {tr('第 {0} 行', line)}
                </span>
                <small>{doc.tab ? tr('已打开的查询') : tr('脚本库')}</small>
                <code>
                  {before}
                  <mark>{text}</mark>
                  {after}
                </code>
              </button>
            )
          })}
          {usedBy.map((path) => {
            const view = path.at(-1)!
            const root = qualify({ name: table, schema: target?.schema ?? '' })
            const sequence = [root, ...path.map(qualify)].join(' → ')
            return (
              <button
                className="usage-item view-usage"
                key={'view:' + nodeKey(view)}
                onClick={() => void goView(view)}
                title={sequence}
              >
                <Eye size={16} />
                <span>
                  <b>{qualify(view)}</b> · {view.materialized && tr('物化视图') + ' · '}
                  {tr('查看 DDL')}
                </span>
                <small>
                  {path.length === 1 ? tr('直接依赖') : tr('第 {0} 层', path.length)} ·{' '}
                  {report?.mode === 'catalog' ? tr('目录依赖') : tr('视图 SQL 推断')}
                </small>
                {path.length > 1 && <code className="usage-path">{sequence}</code>}
              </button>
            )
          })}
          {incoming.map((key, i) => (
            <button
              className="usage-item foreign-item"
              key={'fk' + i}
              onClick={() => {
                dismiss()
                void openTable(profile, key.from, 'columns', undefined, key.column)
              }}
            >
              <Link2 size={16} />
              <span>
                <b>
                  {key.from}.{key.column}
                </b>{' '}
                → {table}.{key.target}
              </span>
              <small>{tr('外键')}</small>
            </button>
          ))}
        </div>
      )}
    </Modal>
  )
}
