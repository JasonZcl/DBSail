import { useEffect, useRef, useState } from 'react'
import { Search, Table2, Columns3, Eye, ArrowUpRight, Square } from 'lucide-react'
import { tr } from '../shared/i18n'
import { canSwitchDatabase, hasSchemas, engineNames, type ObjectHit, type ObjectQuery } from '../shared/model'
import { searchCatalog } from '../shared/objectSearch'
import { targetId, sourceId } from '../shared/connectionScope'
import { call, message, RequestError } from './api'
import { catalogReads } from './catalogReads'
import { selectedSchemas } from './catalogTree'
import { Button, Modal } from './primitives'
import { catalogBy, dismiss, get, markDisconnected, profileBy, useApp } from './state'
import { openTable, refresh } from './workbench'

type Hit = ObjectHit & { database: string }
type Overview = {
  items: Hit[]
  total: number
  checked: number
  more: boolean
  errors: string[]
  current?: string
  stopped?: boolean
}
const cap = 300
const icons = { table: Table2, column: Columns3, view: Eye }

export function ObjectSearchDialog({ profile, initial = '' }: { profile: string; initial?: string }) {
  const id = sourceId(profile)
  const source = useApp((s) => s.profiles.find((p) => p.id === id))
  const target = profileBy(profile)
  const tree = useApp((s) => s.sourceTrees[id])
  const [input, setInput] = useState(initial)
  const [group, setGroup] = useState<ObjectQuery['kind']>('all')
  const [exact, setExact] = useState(false)
  const [scope, setScope] = useState('all')
  const [result, setResult] = useState<Overview>()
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
  const all = multi
    ? (tree?.names.filter((db) => !tree.shown || tree.shown.has(db)) ?? [])
    : [target?.database ?? '']
  const names = scope === 'all' ? all : all.filter((db) => 'db:' + db === scope)
  const available = !!(source && target && (multi ? tree : catalogBy(profile)))
  function stop() {
    ++seq.current
    setResult((s) => s && { ...s, stopped: true, current: undefined })
  }
  async function search() {
    const term = input.trim()
    if (busy || !term || !source || !target || !available || !names.length) return
    const token = ++seq.current
    const report: Overview = { total: names.length, checked: 0, items: [], more: false, errors: [] }
    for (const db of names) {
      if (token !== seq.current) return
      setResult({ ...report, current: db })
      try {
        const filter = hasSchemas(source.engine) ? selectedSchemas(id, db) : undefined
        if (filter && !filter.size) throw Error(tr('当前筛选没有可见架构'))
        const query: ObjectQuery = {
          term,
          kind: group,
          exact,
          limit: cap - report.items.length,
          schemas: filter ? [...filter] : undefined,
        }
        const catalog = catalogBy(profile)
        const found = multi
          ? await catalogReads.run(id, db, async () => {
              if (token !== seq.current || !get().sourceTrees[id]) return
              return (await call('pgBrowse', { id, database: db, search: query })).matches
            })
          : catalog && searchCatalog(catalog, query)
        if (!found) throw Error(tr('连接已断开，请重新连接'))
        report.items = report.items.concat(found.items.map((hit) => ({ ...hit, database: db })))
        report.more = found.more
      } catch (e) {
        report.errors = report.errors.concat(db + ' · ' + message(e))
        if (
          e instanceof RequestError &&
          (e.code === 'DISCONNECTED' || e.code === 'SOURCE_CHANGED') &&
          e.connection &&
          sourceId(e.connection) === id
        ) {
          markDisconnected(e.connection, e.code === 'SOURCE_CHANGED')
          if (e.code === 'SOURCE_CHANGED' || !get().sourceTrees[id]) {
            report.checked++
            report.stopped = true
            break
          }
        }
      }
      report.checked++
      if (report.items.length >= cap) {
        report.more ||= report.checked < report.total
        break
      }
    }
    if (token === seq.current) setResult({ ...report })
  }
  async function jump(hit: Hit) {
    if (!source) return
    const path = multi ? targetId(source, hit.database, hit.schema) : profile
    const field = hit.kind === 'column' ? hit.name : undefined
    dismiss()
    const cat = get().catalogs[path]
    const table = cat?.tables.find((t) => t.name === hit.table)
    if (cat && (!table || (field && !table.columns.some((c) => c.name === field)))) await refresh(path)
    await openTable(path, hit.table, 'columns', undefined, field)
  }
  const summary = result
    ? tr(
        '找到 {0} 项 · 已搜索 {1}/{2} 个库',
        result.items.length,
        result.checked - result.errors.length,
        result.total,
      )
    : ''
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
              {all.map((n) => (
                <option key={n} value={'db:' + n}>
                  {n}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="object-terms">
          <input
            autoFocus
            aria-label={tr('对象名称')}
            value={input}
            maxLength={512}
            disabled={busy}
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
            <Button icon={Square} onClick={stop}>
              {tr('停止')}
            </Button>
          ) : (
            <Button
              tone="primary"
              type="submit"
              icon={Search}
              disabled={!input.trim() || !available || !names.length}
            >
              {tr('搜索')}
            </Button>
          )}
        </div>
      </form>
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
            {result.more && <> · {tr('仅显示前 {0} 项，请缩小范围', cap)}</>}
          </>
        )}
      </div>
      {!!result?.errors.length && (
        <details className="object-errors">
          <summary>{tr('{0} 个库未能搜索，查看原因', result.errors.length)}</summary>
          {result.errors.map((e, i) => (
            <div key={i}>{e}</div>
          ))}
        </details>
      )}
      {!!result?.items.length && (
        <div
          className="object-results"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
            e.preventDefault()
            const row = e.target as HTMLElement
            const next = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling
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
                disabled={!available}
                title={where + ' · ' + label}
                onClick={() => void jump(hit)}
              >
                <Icon size={15} />
                <b>{label}</b>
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
