import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Search, Table2, Columns3, Eye, ArrowUpRight, Square, ChevronLeft, ChevronRight } from 'lucide-react'
import { tr } from '../../shared/i18n'
import { canSwitchDatabase, hasSchemas, engineNames, isMysql, type ObjectQuery } from '../../shared/model'
import { searchCatalog } from '../../shared/catalog/objectSearch'
import { targetId, sourceId } from '../../shared/connections/connectionScope'
import { call, message, RequestError } from '../api'
import { catalogReads } from './catalogReads'
import { selectedSchemas } from './catalogTree'
import { Button, MatchedText, Modal } from '../primitives'
import {
  catalogBy,
  dismiss,
  get,
  markDisconnected,
  profileBy,
  useApp,
  type Modal as AppModal,
} from '../state'
import { openTable, refresh } from '../workbench'
import { firstPage, searchObjectPage, type Hit, type ObjectPage, type SearchCursor } from './objectPages'

const pageSize = 100
const icons = { table: Table2, column: Columns3, view: Eye }

export function ObjectSearchDialog({
  profile,
  initial = '',
  scope: initialScope,
}: Extract<AppModal, { kind: 'objectSearch' }>) {
  const id = sourceId(profile)
  const source = useApp((s) => s.profiles.find((p) => p.id === id))
  const target = profileBy(profile)
  const tree = useApp((s) => s.sourceTrees[id])
  const [input, setInput] = useState(initial)
  const [group, setGroup] = useState<ObjectQuery['kind']>('all')
  const [exact, setExact] = useState(false)
  const [scope, setScope] = useState<string>(initialScope ?? 'all')
  const [owner, setOwner] = useState('')
  const [result, setResult] = useState<ObjectPage>()
  const [pages, setPages] = useState([firstPage])
  const catalog = useApp((s) => catalogBy(profile, s))
  const fieldRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const seq = useRef(0)
  useEffect(
    () => () => {
      ++seq.current
    },
    [],
  )
  const types = { all: tr('全部类型'), table: tr('表'), view: tr('视图'), column: tr('字段') }
  const busy = result?.current !== undefined
  const multi = !!source && canSwitchDatabase(source.engine)
  const database = target?.database ?? ''
  const all = useMemo(
    () => (multi ? (tree?.names.filter((db) => !tree.shown || tree.shown.has(db)) ?? []) : [database]),
    [multi, tree, database],
  )
  const choices = useMemo(
    () =>
      all.map((n) => (
        <option key={n} value={'db:' + n}>
          {n}
        </option>
      )),
    [all],
  )
  const visibleSchemas = tree ? selectedSchemas(id, database) : undefined
  const currentSchema =
    target &&
    hasSchemas(target.engine) &&
    all.includes(database) &&
    (!visibleSchemas || visibleSchemas.has(target.schema))
      ? target.schema
      : undefined
  const names =
    scope === 'all'
      ? all
      : scope === 'current'
        ? currentSchema
          ? [database]
          : []
        : all.filter((db) => 'db:' + db === scope)
  const available = !!(source && target && (multi ? tree : catalog))
  function stop() {
    ++seq.current
    setResult((s) => s && { ...s, stopped: true, current: undefined })
  }
  async function search(path: SearchCursor[] = [firstPage]) {
    const term = input.trim()
    if (busy || !term || !source || !target || !available || !names.length) return
    const token = ++seq.current
    setPages(path)
    if (resultsRef.current) resultsRef.current.scrollTop = 0
    // Prioritise the active database without bringing a hidden branch back into scope.
    const ordered = names.includes(target.database)
      ? [target.database, ...names.filter((db) => db !== target.database)]
      : names
    await searchObjectPage({
      names: ordered,
      start: path[path.length - 1],
      size: pageSize,
      // MySQL-compatible engines can read several catalogs on one connection.
      serial: isMysql(source.engine),
      current: () => token === seq.current,
      progress: setResult,
      read: async (db, offset, limit, active) => {
        const filter = hasSchemas(source.engine) ? selectedSchemas(id, db) : undefined
        if (filter && (!filter.size || (scope === 'current' && !filter.has(target.schema))))
          throw Error(tr('当前筛选没有可见架构'))
        const query: ObjectQuery = {
          term,
          kind: group,
          owner: group === 'column' ? owner.trim() || undefined : undefined,
          exact,
          offset,
          limit,
          schemas: scope === 'current' ? [target.schema] : filter ? [...filter] : undefined,
        }
        if (!multi && catalog) return searchCatalog(catalog, query)
        return catalogReads.run(id, db, async () => {
          if (!active()) return { items: [], more: false }
          if (!get().sourceTrees[id]) throw Error(tr('连接已断开，请重新连接'))
          return call('searchObjects', { id, database: db, search: query })
        })
      },
      stopOnError: (e) => {
        if (
          e instanceof RequestError &&
          (e.code === 'DISCONNECTED' || e.code === 'SOURCE_CHANGED') &&
          e.connection &&
          sourceId(e.connection) === id
        ) {
          markDisconnected(e.connection, e.code === 'SOURCE_CHANGED')
          return e.code === 'SOURCE_CHANGED' || !get().sourceTrees[id]
        }
        return multi && !get().sourceTrees[id]
      },
    })
  }
  function movePage(forward: boolean) {
    if (busy || !available || (forward ? !result?.next : pages.length < 2)) return
    fieldRef.current?.focus()
    if (forward && result?.next) void search([...pages, result.next])
    else void search(pages.slice(0, -1))
  }
  function pageKey(event: KeyboardEvent) {
    if (event.key !== 'PageDown' && event.key !== 'PageUp') return false
    if (!result || (!result.next && pages.length === 1)) return false
    event.preventDefault()
    movePage(event.key === 'PageDown')
    return true
  }
  async function jump(hit: Hit) {
    if (!source) return
    ++seq.current
    const path = multi ? targetId(source, hit.database, hit.schema) : profile
    const field = hit.kind === 'column' ? hit.name : undefined
    dismiss()
    const cat = get().catalogs[path]
    const table = cat?.tables.find((t) => t.name === hit.table)
    if (cat && (!table || (field && !table.columns.some((c) => c.name === field)))) await refresh(path)
    await openTable(path, hit.table, 'columns', undefined, field)
  }
  const offset = (pages.length - 1) * pageSize
  const summary =
    result &&
    (offset && result.items.length
      ? tr(
          '第 {0}–{1} 项 · 本页已搜索 {2}/{3} 个库',
          offset + 1,
          offset + result.items.length,
          result.checked,
          result.total,
        )
      : result.items.length === 1
        ? tr('找到 1 项 · 已搜索 {0}/{1} 个库', result.checked, result.total)
        : tr('找到 {0} 项 · 已搜索 {1}/{2} 个库', result.items.length, result.checked, result.total))
  return (
    <Modal title={tr('搜索数据库对象')} icon={Search} width={680} css="object-search">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void search()
        }}
        onChange={() => {
          if (!busy) setResult(undefined)
        }}
        onKeyDown={(e) => {
          if (
            e.nativeEvent.isComposing ||
            !(e.target instanceof HTMLInputElement) ||
            e.target.type !== 'text'
          )
            return
          if (pageKey(e) || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
          const list = resultsRef.current
          const hit = e.key === 'ArrowDown' ? list?.firstElementChild : list?.lastElementChild
          if (hit instanceof HTMLButtonElement) {
            e.preventDefault()
            hit.focus()
          }
        }}
      >
        <div className="object-scope">
          <b title={source?.name}>
            {source?.name} · {source && engineNames[source.engine]}
          </b>
          {multi && (
            <select
              aria-label={tr('搜索范围')}
              value={scope}
              disabled={busy}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="all">{tr('已显示的数据库 ({0})', all.length)}</option>
              {currentSchema && (
                <option value="current">{tr('当前架构 · {0} / {1}', database, currentSchema)}</option>
              )}
              {choices}
            </select>
          )}
        </div>
        <div className="object-terms">
          <input
            autoFocus
            aria-label={tr('对象名称')}
            value={input}
            maxLength={512}
            ref={fieldRef}
            readOnly={busy}
            onChange={(e) => setInput(e.target.value)}
            placeholder={tr('输入表、视图或字段名')}
          />
          <select
            aria-label={tr('对象类型')}
            value={group}
            disabled={busy}
            onChange={(e) => setGroup(e.target.value as ObjectQuery['kind'])}
          >
            {Object.entries(types).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
          <label className="row">
            <input
              type="checkbox"
              disabled={busy}
              checked={exact}
              onChange={(e) => setExact(e.target.checked)}
            />
            {tr('精确匹配')}
          </label>
          {busy ? (
            <Button
              key="stop"
              type="button"
              icon={Square}
              onClick={(e) => {
                // Avoid a second form submission when Stop is replaced by Search during the click.
                e.preventDefault()
                stop()
                fieldRef.current?.focus()
              }}
            >
              {tr('停止')}
            </Button>
          ) : (
            <Button
              key="search"
              tone="primary"
              type="submit"
              icon={Search}
              disabled={!input.trim() || !available || !names.length}
            >
              {tr('搜索')}
            </Button>
          )}
        </div>
        {group === 'column' && (
          <label className="object-owner">
            {tr('所属表或视图')}
            <input
              value={owner}
              readOnly={busy}
              maxLength={512}
              onChange={(e) => setOwner(e.target.value)}
              placeholder={tr('选填，使用相同的匹配方式')}
            />
          </label>
        )}
      </form>
      <div className="object-info">
        <div aria-live="polite" className="muted object-summary">
          {!available ? (
            tr('连接已断开，请重新连接')
          ) : !names.length ? (
            tr('当前筛选没有可见数据库')
          ) : !result ? (
            tr('仅查找对象名称。打开结果可查看表结构并定位字段。')
          ) : (
            <>
              {summary}
              {busy && <> · {tr('正在搜索 {0}', result.current!)}</>}
              {result.stopped && <> · {tr('已停止')}</>}
            </>
          )}
        </div>
        {result && (pages.length > 1 || result.next) && (
          <div className="object-pager">
            <Button
              small
              icon={ChevronLeft}
              title={tr('上一页')}
              aria-keyshortcuts="PageUp"
              disabled={busy || !available || pages.length <= 1}
              onClick={() => movePage(false)}
            />
            <span>{tr('第 {0} 页', pages.length)}</span>
            <Button
              small
              icon={ChevronRight}
              title={tr('下一页')}
              aria-keyshortcuts="PageDown"
              disabled={busy || !available || !result.next}
              onClick={() => movePage(true)}
            />
          </div>
        )}
      </div>
      {!!result?.errors.length && (
        <details className="object-errors">
          <summary>{tr('{0} 个库未能搜索，查看原因', result.errors.length)}</summary>
          {result.errors.map(({ database, error }) => (
            <div key={database}>
              {database} · {message(error)}
            </div>
          ))}
        </details>
      )}
      {!!result?.items.length && (
        <div
          ref={resultsRef}
          className="object-results"
          onKeyDown={(e) => {
            if (pageKey(e)) return
            const row = e.target as HTMLElement
            let next: Element | null
            if (e.key === 'ArrowDown') next = row.nextElementSibling
            else if (e.key === 'ArrowUp') next = row.previousElementSibling ?? fieldRef.current
            else if (e.key === 'Home') next = e.currentTarget.firstElementChild
            else if (e.key === 'End') next = e.currentTarget.lastElementChild
            else return
            e.preventDefault()
            if (next instanceof HTMLElement) next.focus()
          }}
        >
          {result.items.map((hit, i) => {
            const Icon = icons[hit.kind]
            const label = hit.kind === 'column' ? hit.table + '.' + hit.name : hit.name
            const where = [hit.database, hit.schema].filter(Boolean).join(' / ')
            return (
              <button
                key={i}
                className="object-hit"
                tabIndex={i === 0 ? 0 : -1}
                disabled={!available}
                title={where + ' · ' + label}
                onClick={() => void jump(hit)}
              >
                <Icon size={15} />
                <b>
                  {hit.kind === 'column' && <span className="object-parent">{hit.table}.</span>}
                  <span className="object-name">
                    <MatchedText value={hit.name} term={input.trim()} />
                  </span>
                </b>
                <span>{types[hit.kind]}</span>
                <small>{where}</small>
                <ArrowUpRight size={14} />
              </button>
            )
          })}
        </div>
      )}
    </Modal>
  )
}
