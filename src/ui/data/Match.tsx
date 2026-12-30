import { targetProfiles } from '../catalog/catalogTree'
import { targetLabel } from '../../shared/connections/connectionScope'
import { tr } from '../../shared/i18n'
import { productionTarget, productionNotice } from '../../shared/connections/production'
import { useMemo, useState } from 'react'
import {
  ArrowRightLeft,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  GitCompareArrows,
  RefreshCw,
  Search,
  Table2,
} from 'lucide-react'
import { isNonSql, type Cell, type MatchSummary, type RowDelta, isPg, MAX_SQL } from '../../shared/model'
import { asChange, matchPlan } from '../../shared/data/match'
import { changeSql } from '../../shared/sql/statements'
import { call, message } from '../api'
import { ask, dismiss, profileBy, tableBy, toast, useApp } from '../state'
import { Button, Empty, Modal, IconButton, cx } from '../primitives'
import { connect, invalidatePages, job } from '../workbench'
import { PickTable } from './DataTools'
import { BulkProgress } from './BulkProgress'
import './match.css'

const labels = {
  get insert() {
    return tr('来源独有')
  },
  get update() {
    return tr('字段不同')
  },
  get onlyTarget() {
    return tr('目标独有')
  },
} as const
type Filter = keyof typeof labels | 'all'
const size = 50
function display(value: Cell | undefined) {
  return value === undefined ? (
    <span className="muted">—</span>
  ) : value === null ? (
    <i>NULL</i>
  ) : value === '' ? (
    <i>{tr('空字符串')}</i>
  ) : (
    String(value)
  )
}
export default function Match({ profile, initial }: { profile: string; initial?: string }) {
  const catalogs = useApp((s) => s.catalogs),
    jobs = useApp((s) => s.jobs)
  const [source, from] = useState(profile)
  const [target, to] = useState(
    () => targetProfiles().find((p) => !isNonSql(p.engine) && p.id !== profile && catalogs[p.id])?.id ?? '',
  )
  const [table, origin] = useState(initial ?? '')
  const [destination, dest] = useState(() =>
    catalogs[target]?.tables.some((t) => t.name === initial) ? (initial ?? '') : '',
  )
  const [result, setResult] = useState<MatchSummary>()
  const [checked, tick] = useState(new Set<RowDelta>())
  const [filter, select] = useState<Filter>('all')
  const [q, search] = useState('')
  const [page, setPage] = useState(0)
  const [focus, inspect] = useState<RowDelta>()
  const [error, fail] = useState('')
  const [busy, setBusy] = useState<'compare' | 'apply'>()
  const left = tableBy(source, table),
    right = tableBy(target, destination)
  const profileTo = profileBy(target)
  const issue = useMemo(() => {
    if (!left || !right) return ''
    if (left === right) return tr('请选择两张不同的表。')
    try {
      matchPlan(left, right)
      return ''
    } catch (e) {
      return message(e)
    }
  }, [left, right])
  const waiting = !!(jobs[target] || jobs[source])
  const tx = useApp((s) => s.tx[target])
  const conflict = useApp((s) =>
    s.tabs.some(
      (t) =>
        t.kind === 'table' &&
        ((t.profile === source && t.table === table) || (t.profile === target && t.table === destination)) &&
        Object.keys(t.edits).length > 0,
    ),
  )
  const locked = !!profileTo?.readOnly || right?.transactional === false
  const canSelect = (entry: RowDelta) =>
    !locked && entry.action !== 'onlyTarget' && !(entry.action === 'insert' && result?.insertIssue)
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (result?.changes ?? []).filter(
      (row) =>
        (filter === 'all' || row.action === filter) &&
        (!needle ||
          row.keys.some((k) => String(k).toLowerCase().includes(needle)) ||
          Object.keys(row.values).some((k) => k.toLowerCase().includes(needle))),
    )
  }, [result, filter, q])
  const pages = Math.max(1, Math.ceil(filtered.length / size))
  const rows = filtered.slice(page * size, (page + 1) * size)
  const current = focus && rows.includes(focus) ? focus : rows[0]
  const selectable = rows.filter(canSelect)
  const all = selectable.length > 0 && selectable.every((r) => checked.has(r))
  function reset() {
    setResult(undefined)
    tick(new Set())
    fail('')
    select('all')
    setPage(0)
    search('')
    inspect(undefined)
  }
  function check(items: RowDelta[], add: boolean) {
    const next = new Set(checked)
    for (const entry of items)
      if (add) next.add(entry)
      else next.delete(entry)
    if (next.size > 1000) return fail(tr('一次最多应用 1,000 项，请先减少选择。'))
    fail('')
    tick(next)
  }
  async function compare() {
    reset()
    setBusy('compare')
    try {
      const summary = await job(source, tr('表数据比对'), () =>
        call('compareRows', { source, target, table, destination }),
      )
      setResult(summary)
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(undefined)
    }
  }
  async function apply() {
    if (!right || !profileTo || !result || !checked.size || conflict) return
    try {
      const changes = [...checked].filter(canSelect).map(asChange)
      const codes: string[] = []
      let length = 0
      for (const ch of changes) {
        const sql = changeSql(profileTo.engine, right, ch, true).sql + ';'
        length += sql.length + 1
        if (length > MAX_SQL) throw new Error(tr('SQL 预览过长，请减少选择。'))
        codes.push(sql)
      }
      const insert = changes.filter((c) => c.action === 'insert').length
      if (
        !(await ask({
          title: tr('将选中差异写入目标表？'),
          description:
            targetLabel(profileTo) +
            ' / ' +
            destination +
            tr(' · 新增 ') +
            insert +
            tr(' 行，更新 ') +
            (changes.length - insert) +
            tr(' 行。使用本次比对读取的源值，保留目标独有行。') +
            (tx ? tr('写入后仍需提交事务。') : ''),
          accept: tx ? tr('写入事务') : tr('确认写入'),
          danger: profileTo.env === 'prod',
          production: productionNotice(profileTo),
          code: codes.join('\n'),
        }))
      )
        return
      setBusy('apply')
      const written = await job(target, tr('写入选中差异'), () =>
        call('apply', {
          id: target,
          table: destination,
          changes,
          confirmedTarget: productionTarget(profileTo, destination),
        }),
      )
      invalidatePages(target, destination)
      toast(tr('已写入 ') + written + tr(' 行') + (tx ? tr('，请提交事务') : ''))
      await compare()
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(undefined)
    }
  }
  if (busy === 'compare')
    return <BulkProgress id={source} kind="compare" subtitle={table + ' → ' + destination} />
  const indices = right ? new Map(right.columns.map((c, i) => [c.name, i])) : new Map<string, number>()
  const rowKey = (d: RowDelta) => d.keys.map((v, i) => result?.keys[i] + ' = ' + String(v)).join(' · ')
  const patchRows = current?.action === 'update' ? Object.keys(current.values) : (result?.fields ?? [])
  return (
    <Modal
      title={tr('表数据比对')}
      icon={GitCompareArrows}
      width={960}
      onClose={() => {
        if (!busy) dismiss()
      }}
      footer={
        <>
          <span className="grow muted">
            {result
              ? tr('已选 ') + checked.size + tr(' 项 · 保留目标独有行')
              : tr('以同名主键匹配 · 支持联合主键')}
          </span>
          {checked.size > 0 && (
            <Button tone="ghost" disabled={!!busy} onClick={() => tick(new Set())}>
              {tr('清空选择')}
            </Button>
          )}
          <Button disabled={!!busy} onClick={dismiss}>
            {tr('关闭')}
          </Button>
          {result && (
            <Button
              tone="primary"
              icon={ArrowRight}
              busy={busy === 'apply'}
              disabled={!checked.size || locked || waiting || conflict}
              onClick={apply}
            >
              {tr('预览写入')}
            </Button>
          )}
        </>
      }
    >
      <div className="match-view">
        <fieldset disabled={!!busy} className="match-pickers">
          <PickTable
            profile={source}
            table={table}
            title={tr('来源')}
            choose={(id) => {
              reset()
              from(id)
              origin('')
              if (id) void connect(id, false)
            }}
            change={(name) => {
              reset()
              origin(name)
              if (!destination && catalogs[target]?.tables.some((t) => t.name === name)) dest(name)
            }}
          />
          <IconButton
            icon={ArrowRightLeft}
            title={tr('交换比对方向')}
            onClick={() => {
              reset()
              from(target)
              to(source)
              origin(destination)
              dest(table)
            }}
          />
          <PickTable
            profile={target}
            table={destination}
            title={tr('目标')}
            choose={(id) => {
              reset()
              to(id)
              dest(catalogs[id]?.tables.some((t) => t.name === table) ? table : '')
              if (id) void connect(id, false)
            }}
            change={(name) => {
              reset()
              dest(name)
            }}
          />
          <Button
            icon={result ? RefreshCw : GitCompareArrows}
            tone={result ? undefined : 'primary'}
            disabled={waiting || !left || !right || !!issue || conflict}
            onClick={compare}
          >
            {result ? tr('重新比对') : tr('开始比对')}
          </Button>
        </fieldset>
        {(issue || error || conflict) && (
          <p className="inline-error">
            {conflict ? tr('所选表有未提交的编辑，请先处理后再比对。') : issue || error}
          </p>
        )}
        {!result ? (
          <Empty
            icon={Table2}
            title={tr('选择来源表和目标表')}
            description={tr('逐行核对同名字段，忽略二进制和计算列。每张表最多 100 万行、估算容量 512 MiB。')}
          />
        ) : (
          <>
            <div className="match-summary">
              <span>
                {tr('来源 ')}
                {result.count.source.toLocaleString()} {tr('行')}
              </span>
              <span>
                {tr('目标 ')}
                {result.count.target.toLocaleString()} {tr('行')}
              </span>
              <span className="match-same">
                <CheckCircle2 size={14} />
                {tr('一致 ')}
                {result.count.same.toLocaleString()} {tr('行')}
              </span>
              <span className="grow" />
              <span title={result.fields.join('、')}>
                {tr('比对 ')}
                {result.fields.length} {tr('列')}
              </span>
              <span className="truncate" title={result.keys.join('、')}>
                {tr('主键 ')}
                {result.keys.join('、')}
              </span>
            </div>
            <div className="row diff-tools">
              {(['all', 'insert', 'update', 'onlyTarget'] as const).map((key) => (
                <button
                  className={cx(filter === key && 'active')}
                  key={key}
                  onClick={() => {
                    select(key)
                    setPage(0)
                  }}
                >
                  {key === 'all'
                    ? tr('全部差异 ') + (result.count.insert + result.count.update + result.count.onlyTarget)
                    : labels[key] + ' ' + result.count[key]}
                </button>
              ))}
              <span className="grow" />
              <div className="input-icon">
                <Search size={14} />
                <input
                  placeholder={tr('搜索主键值或字段…')}
                  value={q}
                  onChange={(e) => {
                    search(e.target.value)
                    setPage(0)
                  }}
                />
              </div>
            </div>
            {filtered.length > 0 ? (
              <div className="match-rows">
                <div className="match-list">
                  <div className="match-line match-head">
                    <input
                      type="checkbox"
                      aria-label={tr('选择本页可写差异')}
                      checked={all}
                      disabled={!selectable.length || !!busy}
                      onChange={() => check(selectable, !all)}
                    />
                    <span>{tr('类型')}</span>
                    <span>{tr('主键')}</span>
                    <span>{tr('涉及字段')}</span>
                  </div>
                  {rows.map((d, i) => (
                    <div
                      key={i}
                      className={cx('match-line', current === d && 'focused')}
                      onClick={() => inspect(d)}
                    >
                      <input
                        type="checkbox"
                        checked={checked.has(d)}
                        disabled={!canSelect(d) || !!busy}
                        aria-label={tr('选择 ') + rowKey(d)}
                        onChange={(e) => check([d], e.target.checked)}
                      />
                      <span className={d.action}>{labels[d.action]}</span>
                      <button className="truncate" title={rowKey(d)}>
                        {rowKey(d)}
                      </button>
                      <span className="truncate muted">
                        {d.action === 'update'
                          ? Object.keys(d.values).join('、')
                          : d.action === 'onlyTarget'
                            ? tr('仅查看')
                            : tr('新增整行')}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="match-details">
                  <div className="match-fields match-head">
                    <span>{tr('字段')}</span>
                    <span>{tr('来源值')}</span>
                    <span>{tr('目标值')}</span>
                  </div>
                  {patchRows.map((name) => (
                    <div key={name} className="match-fields">
                      <b>{name}</b>
                      <span>
                        {display(Object.hasOwn(current.values, name) ? current.values[name] : undefined)}
                      </span>
                      <span>{display(current.original?.[indices.get(name)!])}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <Empty
                icon={result.changes.length ? Search : CheckCircle2}
                title={
                  result.changes.length || result.limited ? tr('没有匹配的差异') : tr('比对字段的数据一致')
                }
              />
            )}
            <div className="row match-paging">
              <span className="grow muted">
                {locked
                  ? tr('目标为只读或不支持事务。')
                  : result.insertIssue || tr('仅写入手动选中的记录，写入后重新比对。')}
              </span>
              <IconButton
                small
                icon={ChevronLeft}
                title={tr('上一页差异')}
                onClick={() => setPage(page - 1)}
                disabled={!page}
              />
              <span>
                {page + 1} / {pages}
              </span>
              <IconButton
                small
                icon={ChevronRight}
                title={tr('下一页差异')}
                onClick={() => setPage(page + 1)}
                disabled={page + 1 >= pages}
              />
            </div>
            {result.limited && (
              <p className="muted">
                {tr('总数基于全部记录，每类展示最多 2,000 条且不超过 4 MB。写入后会刷新列表。')}
              </p>
            )}
            {profileTo && isPg(profileTo.engine) && right?.columns.some((c) => c.auto && c.pk) && (
              <p className="muted">{tr('新增时保留来源主键，请另行核对目标库的序列位置。')}</p>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
