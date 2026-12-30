import { tr } from '../../shared/i18n'
import { useEffect, useRef, useState } from 'react'
import {
  Braces,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Download,
  Eye,
  Files,
  ListTree,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Square,
} from 'lucide-react'
import { mongoQueryLimit, type MongoPage } from '../../shared/explore/mongo'
import { call, download, message } from '../api'
import { copyText, openModal, profileBy, report, toast, useApp, type InspectorTab } from '../state'
import { cancel, connect, job, refresh } from '../workbench'
import { Button, cx, Empty, IconButton, MenuButton } from '../primitives'
import { SourcePicker } from '../query/QueryPane'
import { JsonView, pretty } from './JsonView'

const empty = { filter: '', projection: '', sort: '', size: 25 }

function Documents({ rows, offset, indexes }: { rows: string[]; offset: number; indexes: boolean }) {
  const [active, select] = useState(0)
  return (
    <div className="mongo-rows">
      {rows.map((raw, i) => (
        <article key={i} className={cx(active === i && 'active')}>
          <div className="mongo-line">
            <button
              className="mongo-summary"
              aria-expanded={active === i}
              onClick={() => select(active === i ? -1 : i)}
            >
              {active === i ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <small>
                {indexes ? tr('索引') : tr('文档')} {offset + i + 1}
              </small>
              <span className="truncate">{raw.slice(0, 220)}</span>
            </button>
            <IconButton
              small
              title={indexes ? tr('复制索引定义') : tr('复制文档')}
              icon={Copy}
              onClick={() => copyText(pretty(raw))}
            />
          </div>
          {active === i && <JsonView raw={raw} />}
        </article>
      ))}
    </div>
  )
}
export default function MongoPane({ tab }: { tab: InspectorTab }) {
  const id = tab.profile
  const p = profileBy(id)!
  const cat = useApp((s) => s.catalogs[id]),
    pending = useApp((s) => s.jobs[id])
  const [search, searchFor] = useState(''),
    [name, select] = useState('')
  const [draft, edit] = useState(empty)
  const [advanced, expand] = useState(false)
  const [page, show] = useState<MongoPage>()
  const [applied, apply] = useState(empty)
  const [offsets, setOffsets] = useState([0])
  const [indexes, setIndexes] = useState(false)
  const [error, fail] = useState('')
  const [revision, revise] = useState(0)
  const previous = useRef(cat)
  const list = cat?.collections ?? []
  const selected = list.find((c) => c.name === name)
  const visible = list.filter((c) => c.name.toLowerCase().includes(search.trim().toLowerCase()))
  const busy = !!pending
  const changed =
    draft.filter !== applied.filter ||
    draft.sort !== applied.sort ||
    draft.projection !== applied.projection ||
    draft.size !== applied.size
  const offset = offsets.at(-1)!
  async function load(collection = name, query = draft, path = [0], index = false) {
    if (busy || !collection) return
    fail('')
    select(collection)
    setIndexes(index)
    show(undefined)
    try {
      const result = await job(
        id,
        index ? tr('读取索引') : tr('查询文档'),
        async (): Promise<MongoPage> => {
          if (index) return { documents: await call('mongoIndexes', { id, collection }) }
          return call('mongoFind', { id, collection, ...query, offset: path.at(-1)! })
        },
        tab.id,
      )
      if (!index) apply(query)
      setOffsets(path)
      show(result)
      revise((v) => v + 1)
    } catch (e) {
      fail(message(e))
    }
  }
  useEffect(() => {
    if (previous.current === cat || busy) return
    previous.current = cat
    if (!selected) {
      select('')
      fail('')
      show(undefined)
      edit(empty)
      setIndexes(false)
    } else if (indexes || !changed) void load(name, applied, offsets, indexes && selected.type !== 'view')
  }, [cat, busy])
  function reset(collection = name) {
    edit(empty)
    expand(false)
    void load(collection, empty)
  }
  async function exportMatches() {
    const { filter, sort, projection } = applied
    const query = { collection: name, filter, sort, projection }
    try {
      const expected = await job(id, tr('统计匹配文档'), () => call('mongoCount', { id, ...query }), tab.id)
      if (!expected) return toast(tr('没有匹配的文档'))
      openModal({ kind: 'mongoExport', profile: id, query, expected })
    } catch (error) {
      report(error)
    }
  }
  function save() {
    if (!page) return
    download(
      '[\n' + page.documents.join(',\n') + '\n]',
      'mongodb-' + name.slice(0, 60) + '-' + (offset + 1) + '.json',
      'application/json;charset=utf-8',
    )
  }
  return (
    <div className="table-pane mongo-pane">
      <div className="toolbar table-tools">
        <SourcePicker p={p} />
        <span className="sep" />
        <strong>{tr('文档浏览器')}</strong>
        <span className="grow" />
        {pending?.tab === tab.id ? (
          <Button small tone="ghost" icon={Square} onClick={() => cancel(id)}>
            {tr('取消')}
          </Button>
        ) : null}
        <Button small icon={RefreshCw} tone="ghost" disabled={!cat || busy} onClick={() => refresh(id)}>
          {tr('刷新')}
        </Button>
      </div>
      {!cat ? (
        <Empty icon={Braces} title={tr('MongoDB 未连接')}>
          <Button disabled={busy} onClick={() => connect(id)}>
            {tr('连接数据库')}
          </Button>
        </Empty>
      ) : (
        <div className="mongo-body">
          <section className="mongo-list" aria-label={tr('集合与视图')}>
            <div className="mongo-head">
              <strong>{tr('集合与视图')}</strong>
              <span className="grow" />
              {visible.length}
            </div>
            <label className="input-icon">
              <Search size={15} />
              <input
                type="search"
                aria-label={tr('搜索集合')}
                placeholder={tr('搜索集合')}
                value={search}
                onChange={(e) => searchFor(e.target.value)}
              />
            </label>
            <div className="mongo-objects">
              {visible.map((c) => (
                <button
                  key={c.name}
                  title={c.name}
                  disabled={busy}
                  aria-pressed={c.name === name}
                  className={cx('mongo-collection', c.name === name && 'selected')}
                  onClick={() => (c.name === name ? load(name, draft, [0], indexes) : reset(c.name))}
                >
                  {c.type === 'view' ? <Eye size={15} /> : <Files size={15} />}
                  <span className="truncate">{c.name}</span>
                  {c.type === 'view' && <small>{tr('视图')}</small>}
                  {c.type === 'timeseries' && <small>{tr('时序')}</small>}
                </button>
              ))}
              {!visible.length && (
                <p className="muted">{list.length ? tr('无匹配对象') : tr('暂无可见集合')}</p>
              )}
            </div>
          </section>
          {!selected ? (
            <Empty
              icon={Database}
              title={list.length ? tr('选择集合或视图') : tr('没有可浏览的集合')}
              description={
                list.length
                  ? tr('选择左侧对象，按条件读取文档或查看索引。')
                  : tr('请检查数据库名称和账号的读取权限。')
              }
            />
          ) : (
            <section className="mongo-content" aria-label={tr('文档详情')}>
              <div className="mongo-head">
                <strong className="truncate" title={name}>
                  {name}
                </strong>
                <span className="grow" />
                <Button
                  small
                  icon={Braces}
                  tone={!indexes ? 'soft' : 'ghost'}
                  disabled={busy}
                  aria-pressed={!indexes}
                  onClick={() => load()}
                >
                  {tr('文档')}
                </Button>
                {selected.type !== 'view' && (
                  <Button
                    small
                    icon={ListTree}
                    tone={indexes ? 'soft' : 'ghost'}
                    disabled={busy}
                    aria-pressed={indexes}
                    onClick={() => load(name, draft, [0], true)}
                  >
                    {tr('索引')}
                  </Button>
                )}
                {!indexes && (
                  <MenuButton
                    small
                    align="right"
                    icon={Download}
                    tone="ghost"
                    disabled={busy || !page?.documents.length || changed}
                    items={[
                      { text: tr('导出当前页'), icon: Download, run: save },
                      { text: tr('导出全部匹配…'), icon: Files, run: exportMatches },
                    ]}
                  >
                    {tr('导出')}
                  </MenuButton>
                )}
              </div>
              {!indexes && (
                <form
                  className="mongo-filters"
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing &&
                      e.target instanceof HTMLTextAreaElement
                    ) {
                      e.preventDefault()
                      if (!busy) e.currentTarget.requestSubmit()
                    }
                  }}
                  onSubmit={(e) => {
                    e.preventDefault()
                    void load()
                  }}
                >
                  <div className="mongo-line">
                    <label className="mongo-field-box">
                      <span>{tr('筛选')}</span>
                      <textarea
                        rows={1}
                        aria-label={tr('筛选条件')}
                        spellCheck={false}
                        placeholder={'{"status":"active"}'}
                        maxLength={mongoQueryLimit}
                        value={draft.filter}
                        onChange={(e) => edit({ ...draft, filter: e.target.value })}
                      />
                    </label>
                    <Button
                      small
                      tone={advanced || draft.projection || draft.sort ? 'soft' : 'ghost'}
                      icon={SlidersHorizontal}
                      aria-expanded={advanced}
                      onClick={() => expand(!advanced)}
                    >
                      {tr('字段与排序')}
                    </Button>
                    <IconButton
                      small
                      icon={RotateCcw}
                      disabled={busy}
                      title={tr('重置条件')}
                      onClick={() => reset()}
                    />
                    <Button small icon={Play} tone="primary" type="submit" disabled={busy}>
                      {tr('查询')}
                    </Button>
                  </div>
                  {advanced && (
                    <div className="mongo-line mongo-advanced">
                      <label className="mongo-field-box">
                        <span>{tr('字段')}</span>
                        <textarea
                          rows={1}
                          spellCheck={false}
                          aria-label={tr('字段选择')}
                          placeholder={'{"name":1,"_id":0}'}
                          maxLength={mongoQueryLimit}
                          value={draft.projection}
                          onChange={(e) => edit({ ...draft, projection: e.target.value })}
                        />
                      </label>
                      <label className="mongo-field-box">
                        <span>{tr('排序')}</span>
                        <textarea
                          rows={1}
                          spellCheck={false}
                          aria-label={tr('排序')}
                          placeholder={'{"_id":1}'}
                          maxLength={mongoQueryLimit}
                          value={draft.sort}
                          onChange={(e) => edit({ ...draft, sort: e.target.value })}
                        />
                      </label>
                    </div>
                  )}
                </form>
              )}
              {error ? (
                <div role="alert" className="inline-error">
                  {error}
                </div>
              ) : !page ? (
                <Empty title={tr('正在读取…')} />
              ) : (
                <>
                  {changed && !indexes && (
                    <div className="mongo-changed">{tr('条件已更改，点击查询更新结果。')}</div>
                  )}
                  {page.documents.length ? (
                    <Documents rows={page.documents} offset={offset} key={revision} indexes={indexes} />
                  ) : (
                    <Empty title={indexes ? tr('没有索引') : tr('没有匹配的文档')} />
                  )}
                  <div className="mongo-line mongo-foot">
                    <span>
                      {indexes
                        ? page.documents.length + tr(' 个索引')
                        : (page.documents.length
                            ? offset + 1 + ' – ' + (offset + page.documents.length)
                            : '0') + tr(' 篇文档')}
                    </span>
                    <span className="mongo-format">{tr('扩展 JSON')}</span>
                    <span className="grow" />
                    {!indexes && (
                      <>
                        <select
                          aria-label={tr('每页文档数')}
                          value={draft.size}
                          disabled={busy}
                          onChange={(e) => {
                            const q = { ...draft, size: Number(e.target.value) }
                            edit(q)
                            void load(name, q)
                          }}
                        >
                          {[10, 25, 50, 100].map((size) => (
                            <option key={size} value={size}>
                              {size} {tr('篇 / 页')}
                            </option>
                          ))}
                        </select>
                        <IconButton
                          small
                          icon={ChevronLeft}
                          title={tr('上一页')}
                          disabled={changed || busy || offsets.length < 2}
                          onClick={() => load(name, applied, offsets.slice(0, -1))}
                        />
                        <span>{tr('第 {0} 页', offsets.length)}</span>
                        <IconButton
                          small
                          icon={ChevronRight}
                          title={tr('下一页')}
                          disabled={changed || busy || page.next === undefined}
                          onClick={() => load(name, applied, [...offsets, page.next!])}
                        />
                      </>
                    )}
                  </div>
                </>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  )
}
