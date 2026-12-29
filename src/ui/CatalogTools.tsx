import { tr } from '../shared/i18n'
import { useRef, useState, useMemo, memo } from 'react'
import {
  BookOpen,
  ChevronDown,
  Database,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Play,
  Search,
  Square,
  Table2,
} from 'lucide-react'
import {
  dictionaryRows,
  dictionaryText,
  valueFields,
  valueScope,
  type ValueMatch,
} from '../shared/catalogTools'
import { workbook } from '../shared/exchange'
import { engineNames, type Table } from '../shared/model'
import { call, download, message } from './api'
import { ask, dismiss, profileBy, toast, useApp, type Modal as ModalType } from './state'
import { cancel, job, openTable } from './workbench'
import { Button, cx, Empty, Modal } from './primitives'
import './catalogTools.css'

type Match = { table: string; error?: string } & ValueMatch
type Options = Extract<ModalType, { kind: 'catalogTools' }>
function Snippet({ value, term }: { value: string; term: string }) {
  const at = value.toLowerCase().indexOf(term.toLowerCase())
  return at < 0 ? (
    value
  ) : (
    <>
      {value.slice(0, at)}
      <mark>{value.slice(at, at + term.length)}</mark>
      {value.slice(at + term.length)}
    </>
  )
}
const DictionaryPreview = memo(function DictionaryPreview({
  table: t,
  first,
}: {
  table: Table
  first: boolean
}) {
  const [expanded, setExpanded] = useState(first)
  return (
    <details open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <ChevronDown size={14} />
        <strong>{t.name}</strong>
        <small>
          {t.columns.length} {tr('个字段')}
        </small>
      </summary>
      {expanded && (
        <>
          {t.comment && <p>{t.comment}</p>}
          <div>
            {t.columns.slice(0, 40).map((c) => (
              <div key={c.name}>
                <b>{c.name}</b>
                <code>{c.type}</code>
                <span>
                  {[c.pk ? tr('主键') : '', c.nullable ? '' : tr('非空'), c.comment]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            ))}
          </div>
          {t.columns.length > 40 && <small>{tr('预览前 40 个字段，导出将包含全部字段。')}</small>}
        </>
      )}
    </details>
  )
})
export default function CatalogTools({ data }: { data: Options }) {
  const id = data.profile
  const p = profileBy(id)!
  const catalog = useApp((s) => s.catalogs[id])
  const tables = catalog?.tables ?? []
  const dictionary = data.tool === 'dictionary'
  const prod = p.env === 'prod'
  const [keyword, enter] = useState(''),
    [column, pick] = useState(''),
    [filter, narrow] = useState('')
  const [format, setFormat] = useState<'md' | 'xlsx'>('xlsx')
  const [selection, select] = useState(
    () =>
      new Set(
        data.table
          ? [data.table]
          : dictionary
            ? tables.map((t) => t.name)
            : prod
              ? []
              : tables
                  .filter((t) => t.kind === 'table')
                  .slice(0, 50)
                  .map((t) => t.name),
      ),
  )
  const [progress, update] = useState({ done: 0, total: 0, table: '' })
  const [current, apply] = useState<{ keyword: string; column: string }>()
  const [results, show] = useState<Match[]>([])
  const [error, fail] = useState(''),
    [busy, lock] = useState(false)
  const stopped = useRef(false)
  const searchable = useMemo(
    () => (dictionary ? null : new Set(tables.filter((t) => valueFields(t, column || undefined).length > 0))),
    [tables, dictionary, column],
  )
  const chosen = useMemo(
    () => tables.filter((t) => selection.has(t.name) && (!searchable || searchable.has(t))),
    [tables, selection, searchable],
  )
  const visible = useMemo(() => {
    const term = filter.trim().toLowerCase()
    return term
      ? tables.filter((t) => [t.name, t.comment].some((s) => s?.toLowerCase().includes(term)))
      : tables
  }, [tables, filter])
  const enabled = useMemo(
    () => (searchable ? visible.filter((t) => searchable.has(t)) : visible),
    [visible, searchable],
  )
  const all = enabled.length > 0 && enabled.every((t) => selection.has(t.name))
  const fieldCount = useMemo(() => chosen.reduce((n, t) => n + t.columns.length, 0), [chosen])
  const fieldNames = useMemo(() => {
    if (dictionary) return []
    const names = new Set<string>()
    for (const t of tables) {
      for (const c of valueFields(t)) {
        names.add(c.name)
        if (names.size >= 2000) return [...names].sort()
      }
    }
    return [...names].sort()
  }, [tables, dictionary])
  const hits = results.filter((x) => !x.error).length
  function choose(names: string[], yes: boolean) {
    const next = new Set(selection)
    for (const name of names)
      if (yes) next.add(name)
      else next.delete(name)
    select(next)
  }
  async function find() {
    if (busy || !keyword.trim() || !chosen.length) return
    if (
      prod &&
      !(await ask({
        title: tr('在生产环境查找数据？'),
        description:
          tr('将在 ') +
          p.name +
          tr(' 的 ') +
          chosen.length +
          tr(' 个对象中逐表查找。包含匹配可能扫描整张表，请确认范围和执行时机。'),
        accept: tr('开始查找'),
      }))
    )
      return
    lock(true)
    fail('')
    show([])
    stopped.current = false
    apply({ keyword, column })
    update({ done: 0, total: chosen.length, table: '' })
    try {
      await job(id, tr('跨表查找数据'), async () => {
        for (const [i, t] of chosen.entries()) {
          if (stopped.current) break
          update({ done: i, total: chosen.length, table: t.name })
          try {
            const match = await call('findValue', {
              id,
              table: t.name,
              text: keyword,
              column: column || undefined,
            })
            if (match.rows.length) show((prev) => [...prev, { table: t.name, ...match }])
          } catch (err) {
            if (stopped.current) break
            if ((err as { code?: string })?.code === 'DISCONNECTED') throw err
            show((prev) => [...prev, { table: t.name, error: message(err), rows: [], more: false }])
          }
          update({ done: i + 1, total: chosen.length, table: '' })
        }
      })
    } catch (err) {
      if (!stopped.current) fail(message(err))
    } finally {
      lock(false)
    }
  }
  function stop() {
    stopped.current = true
    void cancel(id)
  }
  function save() {
    if (!catalog || !chosen.length) return
    const name =
      (catalog.database || p.name) + (catalog.schema ? '-' + catalog.schema : '') + tr('-数据字典.') + format
    fail('')
    try {
      if (fieldCount > 100000) throw new Error(tr('单次最多导出 10 万个字段，请减少所选表。'))
      if (format === 'xlsx') {
        const { columns, rows } = dictionaryRows(chosen)
        download(
          workbook(columns, rows),
          name,
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
      } else download(dictionaryText(p.engine, catalog, chosen), name, 'text/markdown;charset=utf-8')
      toast(tr('已生成数据字典 · ') + chosen.length + tr(' 个对象'))
    } catch (e) {
      fail(message(e))
    }
  }
  return (
    <Modal
      title={dictionary ? tr('导出数据字典') : tr('跨表查找数据')}
      width={930}
      css="catalog-dialog"
      icon={dictionary ? BookOpen : Search}
      onClose={() => {
        if (!busy) dismiss()
      }}
      footer={
        <>
          <small>
            {tr('已选 ')}
            {chosen.length} / {tables.length} {tr('个对象')}
            {dictionary ? ' · ' + fieldCount + tr(' 个字段') : ''}
          </small>
          <span className="grow" />
          {busy ? (
            <Button icon={Square} onClick={stop}>
              {tr('停止查找')}
            </Button>
          ) : (
            <>
              <Button onClick={dismiss}>{tr('关闭')}</Button>
              {dictionary ? (
                <Button icon={Download} tone="primary" disabled={!chosen.length} onClick={save}>
                  {tr('导出字典')}
                </Button>
              ) : (
                <Button
                  icon={Play}
                  tone="primary"
                  disabled={!chosen.length || !keyword.trim()}
                  onClick={find}
                >
                  {tr('开始查找')}
                </Button>
              )}
            </>
          )}
        </>
      }
    >
      <div className="catalog-location">
        <Database size={15} />
        <strong className="truncate">{p.name}</strong>
        <span className="truncate">
          {engineNames[p.engine]} / {p.database}
          {p.schema ? ' / ' + p.schema : ''}
        </span>
        {prod && <b className="prod-tag">{tr('生产')}</b>}
      </div>
      <div className="catalog-layout">
        <aside>
          <label className="input-icon">
            <Search size={15} />
            <input
              type="search"
              aria-label={tr('过滤表和视图')}
              placeholder={tr('过滤表和视图')}
              value={filter}
              onChange={(e) => narrow(e.target.value)}
            />
          </label>
          <div className="catalog-choices">
            <label>
              <input
                type="checkbox"
                disabled={busy || !enabled.length}
                checked={all}
                aria-label={tr('全选可见对象')}
                onChange={(e) =>
                  choose(
                    enabled.map((t) => t.name),
                    e.target.checked,
                  )
                }
              />
              {tr('全选可见')}
            </label>
            <button className="link" disabled={busy || !selection.size} onClick={() => select(new Set())}>
              {tr('清空')}
            </button>
          </div>
          <div className="catalog-tables">
            {visible.map((t) => (
              <label
                key={t.name}
                title={t.comment || t.name}
                className={cx(!!searchable && !searchable.has(t) && 'disabled')}
              >
                <input
                  type="checkbox"
                  disabled={busy || (!!searchable && !searchable.has(t))}
                  checked={selection.has(t.name) && (!searchable || searchable.has(t))}
                  onChange={(e) => choose([t.name], e.target.checked)}
                  aria-label={tr('选择对象 ') + t.name}
                />
                <Table2 size={14} />
                <span className="truncate">{t.name}</span>
                <small>{t.kind === 'view' ? tr('视图') : t.columns.length}</small>
              </label>
            ))}
            {!visible.length && <small>{tr('没有匹配的对象')}</small>}
          </div>
        </aside>
        <section>
          {dictionary ? (
            <>
              <div className="dictionary-types">
                <button className={cx(format === 'xlsx' && 'active')} onClick={() => setFormat('xlsx')}>
                  <FileSpreadsheet size={19} />
                  <span>
                    Excel<small>{tr('全部字段合并为一张表')}</small>
                  </span>
                </button>
                <button className={cx(format === 'md' && 'active')} onClick={() => setFormat('md')}>
                  <FileText size={19} />
                  <span>
                    Markdown<small>{tr('按表分节，适合项目文档')}</small>
                  </span>
                </button>
              </div>
              <small>{tr('仅使用已加载的表结构，包含字段、注释、默认值、主键、索引与外键。')}</small>
              <div className="dictionary-preview">
                {chosen.slice(0, 80).map((t, i) => (
                  <DictionaryPreview key={t.name} table={t} first={!i} />
                ))}
                {chosen.length > 80 && <small>{tr('仅预览前 80 个对象。')}</small>}
              </div>
            </>
          ) : (
            <>
              <div className="lookup-query">
                <input
                  autoFocus
                  type="search"
                  placeholder={tr('例如订单号、邮箱、客户名称')}
                  value={keyword}
                  maxLength={512}
                  disabled={busy}
                  aria-label={tr('查找内容')}
                  onChange={(e) => enter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) void find()
                  }}
                />
                <input
                  list="lookup-fields"
                  placeholder={tr('全部非二进制列')}
                  value={column}
                  maxLength={512}
                  disabled={busy}
                  aria-label={tr('指定字段名')}
                  onChange={(e) => pick(e.target.value)}
                />
                <datalist id="lookup-fields">
                  {fieldNames.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
              </div>
              <small>{tr('按字面内容匹配，每表最多预览 10 行。指定字段名后，仅查找包含该列的表。')}</small>
              {current && (
                <div className="lookup-progress" aria-live="polite">
                  <span className="truncate">
                    {busy
                      ? tr('正在查找 ') + progress.table
                      : stopped.current
                        ? tr('已停止')
                        : tr('查找结束')}{' '}
                    · {progress.done}/{progress.total}
                  </span>
                  <strong>
                    {tr('命中 ')}
                    {hits} {tr('个对象')}
                  </strong>
                  {results.length > hits && (
                    <small>
                      {results.length - hits} {tr('项失败')}
                    </small>
                  )}
                  <progress max={progress.total || 1} value={progress.done} />
                </div>
              )}
              {current && (
                <small className="truncate">
                  {tr('当前结果匹配 “')}
                  {current.keyword}” {current.column ? ' · ' + current.column : ''}
                </small>
              )}
              <div className="lookup-results">
                {!busy && !results.length && (
                  <Empty icon={Search} title={current ? tr('没有命中记录') : tr('选择需要查找的表')}>
                    {current
                      ? tr('请检查字段、关键词或表范围。')
                      : prod
                        ? tr('生产库默认不选表。')
                        : tr('默认选中前 50 张表。查找可能扫描整表，请按需缩小范围。')}
                  </Empty>
                )}
                {current &&
                  results.map((r) => (
                    <div key={r.table} className="lookup-result">
                      <div>
                        <strong className="truncate">{r.table}</strong>
                        {!r.error && (
                          <>
                            <small>
                              {r.rows.length}
                              {r.more ? '+' : ''} {tr('行')}
                            </small>
                            <Button
                              small
                              tone="ghost"
                              disabled={busy}
                              icon={ExternalLink}
                              onClick={() => {
                                dismiss()
                                void openTable(
                                  id,
                                  r.table,
                                  'rows',
                                  valueScope(current.keyword, current.column || undefined),
                                )
                              }}
                            >
                              {tr('打开匹配记录')}
                            </Button>
                          </>
                        )}
                      </div>
                      {r.error ? (
                        <p className="inline-error">{r.error}</p>
                      ) : (
                        <details open>
                          <summary>
                            <ChevronDown size={13} />
                            {tr('命中样例')}
                          </summary>
                          {r.rows.map((m, i) => (
                            <div key={i} className="lookup-entry">
                              <code className="truncate" title={m.column}>
                                {m.column || tr('匹配行')}
                              </code>
                              <span>
                                <Snippet value={m.value} term={current.keyword} />
                              </span>
                              <small className="truncate" title={m.key}>
                                {m.key}
                              </small>
                            </div>
                          ))}
                        </details>
                      )}
                    </div>
                  ))}
              </div>
            </>
          )}
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
        </section>
      </div>
    </Modal>
  )
}
