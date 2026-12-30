import { tr } from '../../shared/i18n'
import { useEffect, useRef, useState } from 'react'
import {
  Braces,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Download,
  FileJson2,
  Filter,
  ListTree,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import type { SearchPage, SearchSchema, SearchSelection } from '../../shared/explore/types'
import { call, download, message } from '../api'
import { copyText, openModal, useApp, type InspectorTab } from '../state'
import { job } from '../workbench'
import { Button, cx, Empty, IconButton } from '../primitives'
import { JsonView } from './JsonView'
import { InspectorFrame } from './InspectorFrame'

type Draft = SearchSelection & { size: number }
const initial = (index = ''): Draft => ({ index, mode: 'text', query: '', fields: [], size: 25 })

function SearchResults({ page }: { page: SearchPage }) {
  const [selected, select] = useState(0)
  const active = page.documents[selected]
  if (!active)
    return (
      <Empty icon={Search} title={tr('没有命中的文档')}>
        {tr('试试更短的关键词，或清空条件查看所有文档。')}
      </Empty>
    )
  return (
    <div className="hit-results">
      <div className="hit-list">
        {page.documents.map((doc, i) => (
          <button
            key={doc.id}
            className={cx(i === selected && 'active')}
            onClick={() => select(i)}
            aria-pressed={i === selected}
          >
            <div>
              <small>{page.offset + i + 1}</small>
              <b className="truncate" title={doc.id}>
                {doc.id}
              </b>
            </div>
            <span className="truncate">
              {doc.json.slice(doc.json.indexOf('"_source":') + 10).slice(0, 180)}
            </span>
          </button>
        ))}
      </div>
      <div className="json-detail">
        <div className="explorer-strip">
          <FileJson2 size={15} />
          <strong className="truncate">{active.id}</strong>
          <span className="grow" />
          {active.score !== undefined && (
            <small>
              {tr('相关度 ')}
              {active.score.toFixed(3)}
            </small>
          )}
          <IconButton title={tr('复制文档')} icon={Copy} onClick={() => copyText(active.json)} />
        </div>
        <JsonView raw={active.json} />
      </div>
    </div>
  )
}
function remember(pages: SearchPage[], next: SearchPage) {
  const result = [...pages.slice(-5), next]
  let bytes = 0
  for (let i = result.length - 1; i >= 0; i--) {
    for (const doc of result[i].documents) bytes += doc.json.length
    if (bytes > 8_000_000 && i < result.length - 1) return result.slice(i + 1)
  }
  return result
}
export default function SearchPane({ tab }: { tab: InspectorTab }) {
  const id = tab.profile
  const cat = useApp((s) => s.catalogs[id]),
    busy = useApp((s) => !!s.jobs[id])
  const [indexFilter, setIndexFilter] = useState(''),
    [fieldFilter, setFieldFilter] = useState('')
  const [draft, edit] = useState<Draft>(initial),
    [applied, apply] = useState<Draft>()
  const [schema, describe] = useState<SearchSchema>()
  const [pages, cache] = useState<SearchPage[]>([]),
    [at, go] = useState(0)
  const [error, fail] = useState(''),
    [mappingError, warn] = useState('')
  const [advanced, expand] = useState(false)
  const previous = useRef(cat)
  const page = pages[at],
    changed = JSON.stringify(applied) !== JSON.stringify(draft)
  const fields = schema?.fields ?? []
  const indices = cat?.indices?.filter((x) => x.toLowerCase().includes(indexFilter.toLowerCase())) ?? []
  function patch(part: Partial<Draft>) {
    edit((old) => ({ ...old, ...part }))
    fail('')
  }
  async function load(
    next: Draft,
    options: { mapping?: boolean; cursor?: string; keepDraft?: boolean } = {},
  ) {
    if (busy || !next.index) return
    const { mapping, cursor } = options
    if (!cursor) {
      apply(undefined)
      cache([])
      go(0)
      if (!options.keepDraft) edit(next)
    }
    if (mapping) {
      warn('')
      describe(undefined)
      setFieldFilter('')
    }
    fail('')
    try {
      const result = await job(
        id,
        tr('检索文档'),
        async () => {
          if (mapping) {
            try {
              describe(await call('indexSchema', { id, index: next.index }))
            } catch (e) {
              if (
                /取消|超时|cancelled|canceled|timed out/i.test(message(e)) ||
                (e as { code?: string })?.code === 'DISCONNECTED'
              )
                throw e
              warn(message(e))
            }
          }
          return call('indexSearch', { id, ...next, cursor })
        },
        tab.id,
      )
      const updated = cursor ? remember(pages, result) : [result]
      cache(updated)
      go(updated.length - 1)
      apply(next)
    } catch (e) {
      fail(message(e))
    }
  }
  useEffect(() => {
    if (previous.current === cat || busy) return
    previous.current = cat
    if (!cat?.indices?.includes(draft.index)) {
      edit(initial())
      apply(undefined)
      cache([])
      describe(undefined)
      fail('')
      warn('')
    } else if (applied) void load(applied, { mapping: true, keepDraft: true })
    // Refresh the applied selection only after a new catalog arrives.
  }, [cat, busy])
  const index = draft.index
  function nextPage() {
    if (at < pages.length - 1) go(at + 1)
    else if (page?.cursor && applied) void load(applied, { cursor: page.cursor })
  }
  function exportAll() {
    if (!applied || !page) return
    const { index, mode, query, fields, sort } = applied
    openModal({
      kind: 'indexExport',
      profile: id,
      query: { index, mode, query, fields, sort },
      expected: page.total,
    })
  }
  function selectField(name: string) {
    if (!draft.fields.includes(name) && draft.fields.length >= 200) {
      fail(tr('至多选择 200 个字段。'))
      return
    }
    patch({
      fields: draft.fields.includes(name) ? draft.fields.filter((x) => x !== name) : [...draft.fields, name],
    })
  }
  return (
    <InspectorFrame tab={tab}>
      <div className="explorer-body">
        <aside className="explorer-side">
          <div className="explorer-strip">
            <strong>{tr('索引')}</strong>
            <span className="grow" />
            <small>{indices.length}</small>
          </div>
          <label className="input-icon">
            <Search size={15} />
            <input
              type="search"
              aria-label={tr('过滤索引')}
              placeholder={tr('过滤索引')}
              value={indexFilter}
              onChange={(e) => setIndexFilter(e.target.value)}
            />
          </label>
          <div className="explorer-items">
            {indices.map((name) => (
              <button
                key={name}
                disabled={busy}
                className={cx(name === index && 'active')}
                onClick={() => {
                  expand(false)
                  void load(initial(name), { mapping: true })
                }}
                title={name}
              >
                <Database size={15} />
                <span className="truncate">{name}</span>
                {cat?.indexKinds?.[name] === 'stream' ? (
                  <small>{tr('数据流')}</small>
                ) : cat?.indexKinds?.[name] === 'alias' ? (
                  <small>{tr('别名')}</small>
                ) : null}
              </button>
            ))}
            {!indices.length && <small>{tr('没有匹配的索引')}</small>}
          </div>
        </aside>
        {!index ? (
          <Empty
            icon={ListTree}
            title={cat?.indices?.length ? tr('选择索引开始检索') : tr('当前范围内没有开放的索引')}
          >
            {cat?.indices?.length
              ? tr('选择左侧索引，查看字段映射和文档。')
              : tr('请检查连接的索引范围和读取权限。')}
          </Empty>
        ) : (
          <section className="explorer-main">
            <div className="explorer-conditions">
              <div className="explorer-strip query-strip">
                <div className="segment">
                  <button
                    className={cx(draft.mode === 'text' && 'active')}
                    disabled={busy}
                    onClick={() => {
                      if (draft.mode !== 'text') patch({ mode: 'text', query: '' })
                    }}
                  >
                    <Search size={14} />
                    {tr('全文')}
                  </button>
                  <button
                    className={cx(draft.mode === 'dsl' && 'active')}
                    disabled={busy}
                    onClick={() => {
                      if (draft.mode !== 'dsl') patch({ mode: 'dsl', query: '{"match_all": {}}' })
                    }}
                  >
                    <Braces size={14} />
                    DSL
                  </button>
                </div>
                {draft.mode === 'text' ? (
                  <input
                    type="search"
                    className="grow"
                    disabled={busy}
                    value={draft.query}
                    maxLength={32768}
                    aria-label={tr('全文关键词')}
                    placeholder={tr('关键词，留空查看全部')}
                    onChange={(e) => patch({ query: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void load(draft)
                    }}
                  />
                ) : (
                  <small className="grow">{tr('输入 query 条件 · Ctrl + Enter 执行')}</small>
                )}
                <Button
                  small
                  icon={SlidersHorizontal}
                  tone={advanced ? 'soft' : 'ghost'}
                  onClick={() => expand(!advanced)}
                  aria-expanded={advanced}
                >
                  {tr('字段')}
                  {draft.fields.length ? ' ' + draft.fields.length : ''}
                </Button>
                <IconButton
                  title={tr('重置检索')}
                  disabled={busy}
                  icon={RotateCcw}
                  onClick={() => load(initial(index))}
                />
                <Button small tone="primary" disabled={busy} icon={Play} onClick={() => load(draft)}>
                  {tr('检索')}
                </Button>
              </div>
              {draft.mode === 'dsl' && (
                <textarea
                  aria-label={tr('查询 DSL')}
                  className="query-code"
                  maxLength={32768}
                  disabled={busy}
                  value={draft.query}
                  spellCheck={false}
                  onChange={(e) => patch({ query: e.target.value })}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void load(draft)
                    }
                  }}
                />
              )}
              {advanced && (
                <div className="mapping-controls">
                  <div className="explorer-strip">
                    <input
                      type="search"
                      aria-label={tr('搜索映射字段')}
                      className="grow"
                      value={fieldFilter}
                      onChange={(e) => setFieldFilter(e.target.value)}
                      placeholder={tr('搜索字段名或类型')}
                    />
                    <select
                      aria-label={tr('排序字段')}
                      disabled={busy}
                      value={draft.sort?.field || ''}
                      onChange={(e) =>
                        patch({ sort: e.target.value ? { field: e.target.value, desc: false } : undefined })
                      }
                    >
                      <option value="">{tr('默认排序')}</option>
                      {fields
                        .filter(
                          (f) =>
                            ![
                              'text',
                              'nested',
                              'object',
                              'binary',
                              'geo_shape',
                              'geo_point',
                              'dense_vector',
                              'knn_vector',
                            ].includes(f.type),
                        )
                        .map((f) => (
                          <option key={f.name} value={f.name}>
                            {f.name}
                          </option>
                        ))}
                    </select>
                    <button
                      disabled={!draft.sort || busy}
                      onClick={() => draft.sort && patch({ sort: { ...draft.sort, desc: !draft.sort.desc } })}
                    >
                      {draft.sort?.desc ? tr('降序') : tr('升序')}
                    </button>
                    <Button
                      small
                      tone="ghost"
                      disabled={!draft.fields.length || busy}
                      onClick={() => patch({ fields: [] })}
                    >
                      {tr('全部字段')}
                    </Button>
                    <IconButton title={tr('收起映射')} icon={X} onClick={() => expand(false)} />
                  </div>
                  {mappingError ? (
                    <p className="inline-error">{mappingError}</p>
                  ) : (
                    <>
                      <small>
                        {tr('勾选返回字段，留空返回全部。点击漏斗可生成字段存在条件。')}
                        {schema?.more ? tr('已省略超出上限的字段。') : ''}
                      </small>
                      <div className="mapping-grid">
                        {fields
                          .filter((f) =>
                            (f.name + ' ' + f.type).toLowerCase().includes(fieldFilter.toLowerCase()),
                          )
                          .map((f) => (
                            <div key={f.name} className={cx(draft.fields.includes(f.name) && 'enabled')}>
                              <button
                                className="grow"
                                disabled={busy || !!f.source}
                                onClick={() => selectField(f.name)}
                                aria-pressed={draft.fields.includes(f.name)}
                                title={
                                  f.source
                                    ? tr('多字段或别名，请选择原字段 ') + f.source
                                    : f.name + (f.format ? ' · ' + f.format : '')
                                }
                              >
                                <span className="field-check">
                                  {draft.fields.includes(f.name) && <Check size={12} />}
                                </span>
                                <span className="truncate">{f.name}</span>
                                <small>{f.type}</small>
                              </button>
                              <IconButton
                                size={13}
                                title={tr('筛选存在字段 ') + f.name}
                                disabled={busy}
                                icon={Filter}
                                onClick={() =>
                                  patch({
                                    mode: 'dsl',
                                    query: JSON.stringify({ exists: { field: f.name } }, null, 2),
                                  })
                                }
                              />
                            </div>
                          ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            {page ? (
              <>
                <div className="explorer-strip result-tools">
                  <strong>
                    {page.total.toLocaleString()} {tr('篇文档')}
                  </strong>
                  <small>{page.took} ms</small>
                  {changed && <small className="changed-query">{tr('条件已更改，请重新检索')}</small>}
                  <span className="grow" />
                  <Button
                    small
                    tone="ghost"
                    icon={Download}
                    disabled={busy || !page.documents.length}
                    onClick={() =>
                      download(
                        '[\n' + page.documents.map((x) => x.json).join(',\n') + '\n]',
                        index + '-' + (page.offset + 1) + '.json',
                        'application/json',
                      )
                    }
                  >
                    {tr('本页')}
                  </Button>
                  <Button
                    small
                    tone="ghost"
                    icon={Download}
                    disabled={busy || changed || !page.total}
                    onClick={exportAll}
                  >
                    {tr('导出全部')}
                  </Button>
                </div>
                <SearchResults key={page.offset} page={page} />
                <div className="explorer-strip explorer-bottom">
                  <select
                    value={draft.size}
                    aria-label={tr('每页文档数')}
                    disabled={busy}
                    onChange={(e) => load({ ...draft, size: Number(e.target.value) })}
                  >
                    {[10, 25, 50, 100, 200].map((n) => (
                      <option key={n} value={n}>
                        {tr('每页 ')}
                        {n} {tr('篇')}
                      </option>
                    ))}
                  </select>
                  {pages[0].offset > 0 && (
                    <Button small tone="ghost" disabled={busy} onClick={() => load(draft)}>
                      {tr('回到首页')}
                    </Button>
                  )}
                  <span className="grow" />
                  <small>
                    {page.total ? page.offset + 1 : 0} – {page.offset + page.documents.length} /{' '}
                    {page.total.toLocaleString()}
                  </small>
                  <IconButton
                    title={tr('上一页')}
                    icon={ChevronLeft}
                    disabled={!at || busy}
                    onClick={() => go(at - 1)}
                  />
                  <IconButton
                    title={tr('下一页')}
                    icon={ChevronRight}
                    disabled={!page.cursor || busy || changed}
                    onClick={nextPage}
                  />
                </div>
              </>
            ) : (
              <div className="grow" />
            )}
          </section>
        )}
      </div>
    </InspectorFrame>
  )
}
