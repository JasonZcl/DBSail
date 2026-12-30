import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CircleAlert,
  FileCheck2,
  Trash2,
  RotateCcw,
  Check,
  Database,
  Search,
  KeyRound,
  CheckCheck,
  Undo2,
  SquareCode,
  Copy,
  X,
} from 'lucide-react'
import { tr } from '../../../shared/i18n'
import { productionTarget, productionNotice } from '../../../shared/connections/production'
import { targetLabel } from '../../../shared/connections/connectionScope'
import { changeSql, editLayout, isBinary } from '../../../shared/sql/statements'
import type { Table, Cell, Change, Engine } from '../../../shared/model'
import { call, message, RequestError } from '../../api'
import { get, patchTab, profileBy, tableBy, toast, type TableTab, useApp } from '../../state'
import { invalidatePages, job, loadTable, stage } from '../../workbench'
import { Button, IconButton, Modal, ProductionCheck, cx } from '../../primitives'
import {
  reviewItems,
  originalKey,
  compareRow,
  reconcile,
  replaceBaseline,
  canDropField,
  dropField,
  matchesReview,
  type ReviewItem,
  type Decision,
} from './changeReview'
import './changeReview.css'

type Filter = 'all' | Change['action']
const filters = ['all', 'insert', 'update', 'delete'] as const
function label(f: Filter) {
  switch (f) {
    case 'all':
      return tr('全部')
    case 'insert':
      return tr('插入')
    case 'update':
      return tr('修改')
    case 'delete':
      return tr('删除')
  }
}
type Inspection = {
  source: Change
  row?: Cell[] | null
  choices?: Map<string, Decision>
  error?: string
  blocked?: boolean
}
function Value({ value, missing = '—' }: { value?: Cell; missing?: string }) {
  const [full, expand] = useState(false)
  if (value === undefined || value === null || value === '')
    return (
      <i className="review-marker">
        {value === undefined ? missing : value === null ? 'NULL' : tr('空字符串')}
      </i>
    )
  const content = String(value)
  const long = content.length > 320 || content.split('\n', 5).length >= 5
  return (
    <span className="review-value">
      {long && !full ? content.slice(0, 320).split('\n', 4).join('\n') + '…' : content}
      {long && (
        <button type="button" onClick={() => expand(!full)}>
          {full ? tr('收起') : tr('展开全文')}
        </button>
      )}
    </span>
  )
}

function RowDetails({
  table,
  item,
  engine,
  check,
  locked,
  discard,
  choose,
  merge,
  inspect,
  transaction,
}: {
  table: Table
  item: ReviewItem
  engine: Engine
  check?: Inspection
  locked: boolean
  discard: (name?: string) => void
  choose: (name: string, d: Decision) => void
  merge: () => void
  inspect: () => void
  transaction: boolean
}) {
  const [all, showAll] = useState(false)
  const live = check?.row
  const { change } = item
  const deleting = change.action === 'delete'
  const adding = change.action === 'insert'
  const fields = useMemo(() => compareRow(table, change, live ?? undefined), [table, change, live])
  const different = fields.some((f) => f.external)
  const conflicts = fields.filter((f) => f.conflict)
  const missing = conflicts.filter((f) => !check?.choices?.has(f.name)).length
  const displayed = fields.filter((f) => all || deleting || f.staged || f.external)
  const sql = useMemo(
    () => (item.invalid ? '' : changeSql(engine, table, change, true).sql + ';'),
    [engine, item],
  )
  const canRead = !!originalKey(table, change).length
  const binary = fields.some(
    (f) => isBinary(f.column.type) && f.before != null && !/^rowversion$/i.test(f.column.type),
  )
  return (
    <div className="review-detail">
      <div className="review-toolbar">
        <b className="truncate grow" title={item.label}>
          {item.label}
        </b>
        {!adding && (
          <Button
            tone="ghost"
            icon={Database}
            small
            onClick={inspect}
            disabled={locked || !canRead}
            title={
              canRead
                ? tr('只按原主键读取这一行，不会写入数据。')
                : tr('需要完整且非空的原始主键才能核对记录。')
            }
          >
            {tr('核对库中值')}
          </Button>
        )}
        <Button small tone="ghost" icon={RotateCcw} disabled={locked} onClick={() => discard()}>
          {tr('撤销该行更改')}
        </Button>
      </div>
      <div className="review-scroll">
        {transaction && !!live && (
          <p className="review-note">{tr('这里显示当前事务可见的值，可能不包含其他事务的新提交。')}</p>
        )}
        {binary && <p className="review-note">{tr('二进制预览不参与完整值比对。')}</p>}
        {item.invalid && <p className="inline-error">{item.invalid}</p>}
        {check?.error && <p className="inline-error">{check.error}</p>}
        {live === null && (
          <p className="inline-error">
            {tr('按原主键未找到记录。它可能已被删除或更换了主键，请撤销此项后核实。')}
          </p>
        )}
        {live && !different && (
          <p className="review-note success">
            <CheckCheck size={15} />
            {tr('库中可见值与原始记录一致。提交时仍会重新校验。')}
          </p>
        )}
        {different && (
          <div className="review-notice">
            <span>
              {deleting
                ? tr('库中记录已变化。请保留库中记录，核实后再决定是否删除。')
                : missing
                  ? tr('有 {0} 列双方都修改过，请逐列选择。', missing)
                  : tr('合并会更新本地暂存和原始值。需要再次确认才会写入。')}
            </span>
            <Button disabled={locked || !!missing} small onClick={merge} icon={Check}>
              {deleting ? tr('保留库中记录') : tr('合并到暂存')}
            </Button>
          </div>
        )}
        <div className={cx('review-columns', !!live && 'compared')}>
          <div className="review-col-head">
            <span>{tr('字段')}</span>
            <span>{tr('修改前')}</span>
            {!!live && <span>{tr('库中值')}</span>}
            <span>{tr('暂存值')}</span>
          </div>
          {displayed.map(({ name, column, conflict, external, before, current, after, staged }) => (
            <div className={cx('review-field', conflict && 'conflict')} key={name}>
              <span className="review-column" title={column.type}>
                {column.pk && <KeyRound size={12} />}
                {name}
              </span>
              <span className={cx((deleting || staged) && !adding && 'old')}>
                <Value value={before} />
              </span>
              {!!live && (
                <span className={cx(external && 'other')}>
                  <Value value={current} />
                </span>
              )}
              <span className={cx(staged && 'proposed', deleting && 'old')}>
                <Value value={after} missing={deleting ? tr('删除') : adding ? 'DEFAULT' : tr('未修改')} />
                {staged && !check?.blocked && canDropField(change, column) && (
                  <IconButton
                    small
                    title={tr('撤销字段 {0}', name)}
                    icon={Undo2}
                    disabled={locked}
                    onClick={() => discard(name)}
                  />
                )}
              </span>
              {conflict && (
                <div className="review-decisions">
                  <span>{tr('此列有冲突')}</span>
                  {(['theirs', 'mine'] as const).map((d) => (
                    <Button
                      small
                      key={d}
                      aria-pressed={check?.choices?.get(name) === d}
                      disabled={locked}
                      onClick={() => choose(name, d)}
                    >
                      {d === 'mine' ? tr('保留暂存值') : tr('采用库中值')}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
        {adding && !displayed.length && <p className="review-note">{tr('所有字段均使用数据库默认值。')}</p>}
        {!deleting && (all || fields.length > displayed.length) && (
          <Button small tone="ghost" onClick={() => showAll(!all)}>
            {all ? tr('只看有变化的字段') : tr('显示全部 {0} 列', fields.length)}
          </Button>
        )}
        {sql && (
          <details className="review-sql" open>
            <summary>
              <SquareCode size={14} />
              {different ? tr('合并前的 SQL') : tr('本项 SQL')}
            </summary>
            <pre className="code">{sql}</pre>
          </details>
        )}
      </div>
    </div>
  )
}

export function CommitModal({ tab, table, close }: { tab: TableTab; table: Table; close: () => void }) {
  const p = profileBy(tab.profile)!
  const tx = useApp((s) => !!s.tx[tab.profile])
  const rollback = useApp((s) => !!s.catalogs[tab.profile]?.needsRollback)
  const working = useApp((s) => !!s.jobs[tab.profile])
  const notice = productionNotice(p)
  const [typed, setTyped] = useState('')
  const ready = !notice || typed === notice.phrase
  const confirmedTarget = productionTarget(p, table.name)
  useEffect(() => setTyped(''), [confirmedTarget, tab.edits, tx])
  const [busy, wait] = useState<'apply' | 'review' | 'bulk'>()
  const [error, fail] = useState('')
  const [checks, record] = useState<Map<number, Inspection>>(() => new Map())
  const [selected, pick] = useState<number>()
  const [filter, narrow] = useState<Filter>('all')
  const [query, search] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const items = useMemo(
    () => reviewItems(p.engine, table, tab.edits, tab.browse.offset),
    [tab.edits, p.engine, table, tab.browse.offset],
  )
  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return items.filter((x) => (filter === 'all' || filter === x.change.action) && matchesReview(x, needle))
  }, [items, filter, query])
  const current = matches.find((x) => x.id === selected) ?? matches[0]
  const counts = useMemo(
    () => ({
      all: items.length,
      insert: items.filter((x) => x.change.action === 'insert').length,
      update: items.filter((x) => x.change.action === 'update').length,
      delete: items.filter((x) => x.change.action === 'delete').length,
    }),
    [items],
  )
  const info = (item: ReviewItem) => {
    const entry = checks.get(item.id)
    return entry?.source === item.change ? entry : undefined
  }
  const entry = current && info(current)
  const issues = items.filter((item) => item.invalid || info(item)?.blocked)
  const blocked = issues[0]
  const reviewable = useMemo(
    () => items.filter((item) => originalKey(table, item.change).length > 0),
    [table, items],
  )
  const inspected = reviewable.filter((item) => info(item)?.row !== undefined).length
  const locked = working || !!busy
  const layout = tab.page?.editLayout ?? editLayout(table)
  const reset = () => {
    narrow('all')
    search('')
  }
  const reveal = (item: ReviewItem) => {
    reset()
    pick(item.id)
  }
  const remember = (item: ReviewItem, value: Omit<Inspection, 'source'>) => {
    record((prev) => new Map(prev).set(item.id, { ...value, source: item.change }))
  }
  const valid = () => {
    const s = get()
    const live = s.tabs.find((t) => t.id === tab.id)
    if (
      live?.kind !== 'table' ||
      live.profile !== tab.profile ||
      live.table !== tab.table ||
      live.page !== tab.page ||
      live.edits !== tab.edits ||
      !!s.tx[tab.profile] !== tx ||
      tableBy(tab.profile, tab.table) !== table ||
      s.jobs[tab.profile]
    ) {
      fail(tr('当前数据或会话已变化，请关闭预览后重新核对。'))
      return false
    }
    return true
  }
  useEffect(() => {
    const active = list.current?.querySelector<HTMLButtonElement>('.review-item.active')
    active?.scrollIntoView({ block: 'nearest' })
  }, [current?.id])
  const finished = () => {
    close()
    toast(tr('已没有待提交的修改。未写入数据库。'), 'info')
  }
  const drop = (name?: string) => {
    if (!current || locked || !valid()) return
    const change = name === undefined ? undefined : dropField(current.change, name)
    if (stage(tab, current.id, change)) {
      fail('')
      if (!change && items.length === 1) finished()
      else if (!change && (matches.length === 1 || items.length === 2)) reset()
    }
  }
  const inspect = async (targets: ReviewItem[]) => {
    if (locked || !targets.length || rollback || !valid()) return
    const keys = targets.map((item) => originalKey(table, item.change))
    if (keys.some((key) => !key.length)) return
    const bulk = targets.length > 1
    wait(bulk ? 'bulk' : 'review')
    fail('')
    try {
      const rows = await job(
        p.id,
        tr('核对库中值'),
        () => call('reviewRows', { id: p.id, table: table.name, layout, keys }),
        tab.id,
      )
      if (!valid()) return
      if (rows.length !== targets.length) throw Error(tr('核对返回的记录数异常，请重新核对。'))
      const next = new Map(checks)
      let first: ReviewItem | undefined
      for (const [i, item] of targets.entries()) {
        const row = rows[i]
        const changed = !row || compareRow(table, item.change, row).some((c) => c.external)
        if (changed) first ??= item
        const prior = info(item)
        // Keep explicit choices only if the entire inspected row is unchanged.
        const choices = row && prior?.row?.every((v, j) => v === row[j]) ? prior.choices : undefined
        next.set(item.id, { source: item.change, row, blocked: changed, choices })
      }
      record(next)
      if (bulk && first) reveal(first)
    } catch (e) {
      // Do not discard earlier conflict information on a read error.
      fail(message(e))
    } finally {
      wait(undefined)
    }
  }
  const merge = () => {
    if (locked || !current || !entry?.row || !tab.page || !valid()) return
    try {
      const change =
        current.change.action === 'delete'
          ? undefined
          : reconcile(table, current.change, entry.row, entry.choices ?? new Map())
      const rows = tab.page.rows.slice()
      rows[current.id] = entry.row
      const history = replaceBaseline(tab, current.id, change)
      patchTab(tab.id, { ...history, page: { ...tab.page, rows } })
      fail('')
      if (!Object.keys(history.edits).length) finished()
      else {
        reveal(current)
        toast(tr('本地暂存已更新，尚未写入数据库。'), 'info')
      }
    } catch (e) {
      fail(message(e))
    }
  }
  const submit = async () => {
    if (
      !ready ||
      !items.length ||
      blocked ||
      locked ||
      rollback ||
      items.length !== matches.length ||
      !valid()
    )
      return
    setTyped('')
    wait('apply')
    fail('')
    try {
      const n = await job(
        p.id,
        tr('提交变更'),
        () =>
          call('apply', {
            id: p.id,
            table: table.name,
            layout,
            confirmedTarget,
            changes: items.map((x) => x.change),
          }),
        tab.id,
      )
      invalidatePages(tab.profile, tab.table, tab.id)
      patchTab(tab.id, { edits: {}, undo: [], redo: [] })
      close()
      await loadTable(tab, {}, true)
      toast(tx ? tr('已将 {0} 项变更写入当前事务，仍需提交事务', n) : tr('已提交 {0} 项变更', n))
    } catch (e) {
      const item = e instanceof RequestError && e.changeIndex !== undefined ? items[e.changeIndex] : undefined
      if (item && e instanceof RequestError) {
        reveal(item)
        remember(item, { blocked: e.code === 'ROW_CONFLICT', error: message(e) })
      } else fail(message(e))
    } finally {
      wait(undefined)
    }
  }
  const copySql = async () => {
    // Only materialize a multi-row script on demand. A large preview must
    // not allocate a second string containing every row on each keystroke.
    let length = 0
    const lines: string[] = []
    try {
      for (const item of items) {
        const sql = changeSql(p.engine, table, item.change, true).sql + ';'
        length += sql.length + 2
        if (length > 4_000_000) throw Error(tr('SQL 总长度超过 400 万字符，请逐项查看。'))
        lines.push(sql)
      }
      await navigator.clipboard.writeText(lines.join('\n\n'))
      toast(tr('已复制全部 {0} 条 SQL', items.length))
    } catch (e) {
      fail(message(e))
    }
  }

  const target = targetLabel(p) + ' / ' + table.name
  return (
    <Modal
      title={tr('预览数据变更')}
      icon={FileCheck2}
      width={items.length === 1 ? 780 : 960}
      css={cx('review-dialog', items.length === 1 && 'single-change')}
      onClose={() => {
        if (!busy) close()
      }}
      footer={
        <>
          <span className="grow muted">
            {tx ? tr('写入当前事务，稍后提交或回滚') : tr('所有变更将作为一笔事务提交')}
          </span>
          <Button disabled={!!busy} onClick={close}>
            {tr('取消')}
          </Button>
          {matches.length !== items.length ? (
            <Button onClick={reset} disabled={locked}>
              {tr('显示全部 {0} 项', items.length)}
            </Button>
          ) : blocked && blocked !== current ? (
            <Button icon={CircleAlert} onClick={() => reveal(blocked)} disabled={locked}>
              {tr('定位待处理项')}
            </Button>
          ) : (
            <Button
              icon={counts.delete ? Trash2 : Check}
              tone={counts.delete || p.env === 'prod' ? 'danger' : 'primary'}
              disabled={!ready || locked || !!blocked || rollback || !items.length}
              busy={busy === 'apply'}
              onClick={submit}
            >
              {tx ? tr('写入事务') : tr('确认提交')}
            </Button>
          )}
        </>
      }
    >
      {notice && <ProductionCheck notice={notice} value={typed} onChange={setTyped} disabled={locked} />}
      <div className="review-context">
        <Database size={15} />

        {items.length === 1 && (
          <b className={'single-kind ' + items[0].change.action}>{label(items[0].change.action)}</b>
        )}
        <span className="grow review-target" title={target}>
          {target}
        </span>
        {!!counts.delete && (
          <span className="review-warning">
            <Trash2 size={13} />
            {tr('将删除 {0} 行', counts.delete)}
          </span>
        )}
        {reviewable.length > 1 && (
          <Button
            small
            tone="ghost"
            icon={CheckCheck}
            busy={busy === 'bulk'}
            title={tr('按原主键只读核对修改和删除，不包含新增行。')}
            disabled={locked || rollback || items.length !== matches.length}
            onClick={() => inspect(reviewable)}
          >
            {tr('批量核对 {0}', reviewable.length)}
          </Button>
        )}
        <Button
          small
          tone="ghost"
          icon={Copy}
          onClick={copySql}
          disabled={locked || !!blocked || items.length !== matches.length}
        >
          {tr('复制全部 SQL')}
        </Button>
      </div>
      {items.length > 1 && (
        <div className="review-tools">
          {filters.map((k) => (
            <button
              type="button"
              className={cx('review-filter', k)}
              key={k}
              aria-pressed={filter === k}
              onClick={() => narrow(k)}
              disabled={locked || (!counts[k] && filter !== k)}
            >
              {label(k)} <b>{counts[k]}</b>
            </button>
          ))}
          {issues.length > 0 ? (
            <Button
              small
              icon={CircleAlert}
              disabled={locked}
              title={tr('定位下一处需处理的变更')}
              onClick={() => reveal(issues.find((x) => current && x.order > current.order) ?? issues[0])}
            >
              {tr('待处理 {0}', issues.length)}
            </Button>
          ) : (
            inspected > 0 && <small className="review-checked">{tr('已核对 {0}', inspected)}</small>
          )}
          <span className="grow" />
          <div className="input-icon">
            <Search size={14} />
            <input
              value={query}
              disabled={locked}
              placeholder={tr('搜索主键、修改字段或值')}
              aria-label={tr('搜索暂存记录')}
              onChange={(e) => search(e.target.value)}
            />
            {query && <IconButton title={tr('清除搜索')} icon={X} onClick={() => search('')} />}
          </div>
        </div>
      )}
      {(error || rollback) && (
        <p className="inline-error">{rollback ? tr('当前事务已出错，请先回滚') : error}</p>
      )}
      {current ? (
        <div className="review-body">
          <div
            className="review-list"
            ref={list}
            role="group"
            aria-label={tr('暂存记录')}
            onKeyDown={(e) => {
              if (locked || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
              if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
              e.preventDefault()
              const i =
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? matches.length - 1
                    : matches.indexOf(current) + (e.key === 'ArrowDown' ? 1 : -1)
              if (matches[i]) {
                pick(matches[i].id)
                list.current?.querySelectorAll<HTMLButtonElement>('.review-item')[i]?.focus()
              }
            }}
          >
            {matches.map((item) => (
              <button
                type="button"
                key={item.id}
                disabled={locked}
                aria-pressed={current === item}
                tabIndex={current === item ? 0 : -1}
                onClick={() => pick(item.id)}
                className={cx('review-item', item.change.action, current === item && 'active')}
              >
                <span className="review-row-id">
                  <span>#{item.order + 1}</span>
                  <b>{label(item.change.action)}</b>
                  <span className="grow" />
                  {item.invalid || info(item)?.blocked || info(item)?.error ? (
                    <CircleAlert size={15} />
                  ) : info(item)?.row ? (
                    <CheckCheck size={14} />
                  ) : null}
                </span>
                <span className="truncate" title={item.label}>
                  <KeyRound size={11} />
                  {item.label}
                </span>
              </button>
            ))}
          </div>
          <RowDetails
            key={current.id}
            table={table}
            item={current}
            engine={p.engine}
            check={entry}
            transaction={tx}
            locked={locked}
            discard={drop}
            inspect={() => inspect([current])}
            merge={merge}
            choose={(name, d) =>
              remember(current, { ...entry, choices: new Map(entry?.choices).set(name, d) })
            }
          />
        </div>
      ) : (
        <div className="review-empty">
          {tr('未找到匹配的暂存记录')}
          <Button small onClick={reset}>
            {tr('清除筛选')}
          </Button>
        </div>
      )}
    </Modal>
  )
}
