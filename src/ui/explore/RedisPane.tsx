import { tr } from '../../shared/i18n'
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Clock3, Copy, KeyRound, RefreshCw, Search } from 'lucide-react'
import {
  redisTypes,
  redisDuration,
  type RedisKey,
  type RedisPart,
  type RedisScan,
  type RedisDetail,
  type RedisType,
} from '../../shared/explore/redis'
import { call, message } from '../api'
import { copyText, profileBy, useApp, type InspectorTab } from '../state'
import { connect, job } from '../workbench'
import { Button, IconButton, cx, Empty } from '../primitives'
import { SourcePicker } from '../query/QueryPane'
import './redis.css'

function partText(part: RedisPart) {
  return (part.binary ? 'Base64 · ' : '') + part.text + (part.truncated ? '…' : '')
}
function keyName(key: RedisKey) {
  return key.name.bytes ? partText(key.name) : tr('（空键名）')
}
function Kind({ type }: { type: string }) {
  return <span className={'redis-kind kind-' + type}>{type}</span>
}
function Pager({
  name,
  path,
  next,
  busy,
  go,
}: {
  name: string
  path: string[]
  next?: string
  busy: boolean
  go: (path: string[]) => void
}) {
  return (
    <div className="redis-pages">
      <IconButton
        small
        icon={ChevronLeft}
        title={tr('{0}上一批', name)}
        disabled={busy || path.length < 2}
        onClick={() => go(path.slice(0, -1))}
      />
      <span>{tr('第 {0} 批', path.length)}</span>
      <IconButton
        small
        icon={ChevronRight}
        title={tr('{0}下一批', name)}
        disabled={busy || !next}
        onClick={() => next && go([...path, next])}
      />
    </div>
  )
}
function Payload({ data, path }: { data: RedisDetail; path: string[] }) {
  if (data.notice) return <Empty icon={KeyRound} title={data.notice} />
  const value = data.rows[0]?.[0]
  if (data.key.type === 'string' && value) {
    const offset = Number(path.at(-1))
    return (
      <>
        <div className="redis-value-tools row">
          <span>{value.binary ? 'Base64' : 'UTF-8'}</span>
          {!!value.bytes && (
            <span>
              {tr('字节 ')}
              {offset + 1} – {offset + value.bytes}
            </span>
          )}
          <div className="grow" />
          <Button small icon={Copy} tone="ghost" onClick={() => copyText(value.text)}>
            {data.next || offset ? tr('复制本批') : tr('复制值')}
          </Button>
        </div>
        {value.bytes ? (
          <pre className="redis-string">{value.text}</pre>
        ) : (
          <Empty title={tr('空字符串')} icon={KeyRound} />
        )}
      </>
    )
  }
  if (!data.rows.length)
    return <Empty title={tr('本批没有数据')} description={data.next ? tr('可继续查看下一批。') : undefined} />
  return (
    <div className="redis-rows">
      <table>
        <thead>
          <tr>
            {data.labels.map((label) => (
              <th key={label}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>
                  <div>
                    <code>{cell.bytes ? partText(cell) : <em>{tr('空字符串')}</em>}</code>
                    {!cell.truncated && (
                      <IconButton
                        small
                        size={13}
                        icon={Copy}
                        title={tr('复制') + data.labels[j]}
                        onClick={() => copyText(cell.text)}
                      />
                    )}
                  </div>
                  {cell.truncated && (
                    <small>
                      {tr('仅预览前 16 KiB，共 ')}
                      {cell.bytes.toLocaleString()} {tr('字节')}
                    </small>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function RedisPane({ tab }: { tab: InspectorTab }) {
  const id = tab.profile
  const p = profileBy(id)!
  const catalog = useApp((s) => s.catalogs[id])
  const pending = useApp((s) => s.jobs[id])
  const [pattern, setPattern] = useState('')
  const [filter, setFilter] = useState<RedisType | ''>('')
  const [applied, apply] = useState({ pattern: '', type: '' as RedisType | '' })
  const [page, setPage] = useState<RedisScan>()
  const [path, setPath] = useState(['0'])
  const [detail, setDetail] = useState<RedisDetail>()
  const [chunks, setChunks] = useState(['0'])
  const [error, fail] = useState('')
  const loaded = useRef<typeof catalog | undefined>(undefined)
  const keys = useRef<HTMLDivElement>(null)
  const busy = !!pending
  async function scan(next = ['0'], search = { pattern, type: filter }) {
    fail('')
    try {
      const data = await job(
        id,
        tr('扫描键'),
        () =>
          call('redisScan', {
            id,
            pattern: search.pattern,
            type: search.type || undefined,
            cursor: next.at(-1)!,
          }),
        tab.id,
      )
      data.keys.sort((a, b) => a.name.text.localeCompare(b.name.text))
      setPage(data)
      apply(search)
      setPath(next)
      setDetail(undefined)
      keys.current?.scrollTo(0, 0)
    } catch (e) {
      fail(message(e))
    }
  }
  async function inspect(key: RedisKey, next = ['0']) {
    if (key.token === undefined) return
    fail('')
    try {
      const token = key.token
      const value = await job(
        id,
        tr('读取键'),
        () => call('redisRead', { id, token, cursor: next.at(-1)! }),
        tab.id,
      )
      setDetail(value)
      setChunks(next)
    } catch (e) {
      fail(message(e))
    }
  }
  useEffect(() => {
    if (!catalog) {
      loaded.current = undefined
      setPage(undefined)
      setDetail(undefined)
      return
    }
    if (loaded.current === catalog || busy) return
    loaded.current = catalog
    void scan()
  }, [catalog, busy])
  const selected = detail?.key
  return (
    <div className="table-pane redis-pane">
      <div className="toolbar table-tools">
        <SourcePicker p={p} />
        <span className="sep" />
        <strong>{tr('键浏览器')}</strong>
        <span className="grow" />
        {page?.total !== undefined && (
          <span className="muted">
            {tr('全库 ')}
            {page.total.toLocaleString()} {tr('个键')}
          </span>
        )}
        <Button small icon={RefreshCw} tone="ghost" disabled={!catalog || busy} onClick={() => scan()}>
          {tr('刷新')}
        </Button>
      </div>
      {!catalog ? (
        <Empty title={tr('Redis 未连接')} icon={KeyRound}>
          <Button disabled={busy} onClick={() => connect(id)}>
            {tr('连接数据库')}
          </Button>
        </Empty>
      ) : (
        <>
          <form
            className="redis-search"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy) void scan()
            }}
          >
            <div className="input-icon">
              <Search size={15} />
              <input
                aria-label={tr('键名匹配模式')}
                placeholder={tr('匹配键名，例如 order:*')}
                maxLength={512}
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
              />
            </div>
            <select
              aria-label={tr('键类型')}
              value={filter}
              onChange={(e) => setFilter(e.target.value as RedisType | '')}
            >
              <option value="">{tr('全部类型')}</option>
              {redisTypes.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
            <Button small type="submit" tone="primary" disabled={busy}>
              {tr('查找')}
            </Button>
            <Button
              small
              tone="ghost"
              disabled={busy}
              onClick={() => {
                setPattern('')
                setFilter('')
                void scan(['0'], { pattern: '', type: '' })
              }}
            >
              {tr('重置')}
            </Button>
          </form>
          {error && (
            <div role="alert" className="inline-error redis-error">
              {error}
            </div>
          )}
          <div className="redis-body">
            <section className="redis-browser" aria-label={tr('键列表')}>
              <div className="redis-line">
                <strong className="truncate" title={applied.pattern || '*'}>
                  {applied.pattern || '*'}
                  {applied.type && ' · ' + applied.type}
                </strong>
                <span className="grow" />
                <span>
                  {tr('本批 ')}
                  {page?.keys.length ?? 0} {tr('个键')}
                </span>
              </div>
              <div className="redis-keys" ref={keys}>
                {page?.keys.map((k, i) => (
                  <button
                    className={cx(
                      'redis-key',
                      k.token !== undefined && selected?.token === k.token && 'selected',
                    )}
                    key={k.token ?? i}
                    disabled={busy || k.token === undefined}
                    title={k.token === undefined ? tr('键名超过 32 KiB，仅显示预览') : keyName(k)}
                    onClick={() => inspect(k)}
                  >
                    <Kind type={k.type} />
                    <span className="truncate">{keyName(k)}</span>
                    <small>{redisDuration(k.ttl)}</small>
                  </button>
                ))}
                {page && !page.keys.length && (
                  <Empty
                    title={page.next ? tr('本批没有匹配的键') : tr('没有匹配的键')}
                    description={page.next ? tr('可继续扫描下一批。') : tr('可修改匹配模式或重置筛选。')}
                    icon={Search}
                  />
                )}
              </div>
              <div className="redis-line redis-foot">
                <small>{page?.next ? tr('可继续扫描') : page ? tr('扫描完成') : ''}</small>
                <Pager
                  name={tr('键列表')}
                  path={path}
                  next={page?.next}
                  busy={busy}
                  go={(next) => scan(next, applied)}
                />
              </div>
            </section>
            <section className="redis-detail" aria-label={tr('键详情')}>
              {detail && selected ? (
                <>
                  <div className="redis-summary">
                    <div className="row">
                      <Kind type={selected.type} />
                      <strong title={keyName(selected)} className="truncate">
                        {keyName(selected)}
                      </strong>
                      {!selected.name.truncated && (
                        <IconButton
                          small
                          icon={Copy}
                          title={tr('复制键名')}
                          onClick={() => copyText(selected.name.text)}
                        />
                      )}
                      <div className="grow" />
                      <IconButton
                        small
                        icon={RefreshCw}
                        title={tr('重新读取键')}
                        disabled={busy}
                        onClick={() => inspect(selected)}
                      />
                    </div>
                    <div className="row muted">
                      <Clock3 size={14} />
                      <span title={selected.ttl + ' ms'}>
                        {tr('读取时有效期　')}
                        {redisDuration(selected.ttl)}
                      </span>
                      {detail.size !== undefined && (
                        <>
                          <span className="sep" />
                          <span>
                            {detail.size.toLocaleString()} {detail.unit}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <Payload data={detail} path={chunks} key={selected.token + ':' + chunks.at(-1)} />
                  <div className="redis-line redis-foot">
                    <small>{detail.next ? tr('可继续读取') : detail.notice ? '' : tr('本次读取完成')}</small>
                    <Pager
                      name={tr('键值')}
                      path={chunks}
                      next={detail.next}
                      busy={busy}
                      go={(next) => inspect(selected, next)}
                    />
                  </div>
                </>
              ) : (
                <Empty
                  icon={KeyRound}
                  title={tr('选择一个键查看内容')}
                  description={tr('按批扫描键名，选择后再读取值。')}
                />
              )}
            </section>
          </div>
        </>
      )}
      {busy && <div className="loading-line" />}
    </div>
  )
}
