import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Check, Filter, FilterX, Search, X } from 'lucide-react'
import { tr } from '../../../shared/i18n'
import type { Field } from '../../../shared/model'
import { binaryField } from '../../../shared/sql/results'
import { Button, IconButton, Modal, cx } from '../../primitives'
import type { GridRow } from '../gridSelection'
import { keyLabel, pageFilterRows, pageValues, valueKey, type PageFilters, type ValueKey } from './pageFilter'
import type { MenuEntry } from '../../state'

type Apply = (column: number, values?: Set<ValueKey>) => void
type Props = {
  data: GridRow[]
  fields: Field[]
  rules: PageFilters
  column: number
  apply: Apply
  close: () => void
}
function PageValueFilter({ data, fields, rules, column, apply, close }: Props) {
  const [picked, set] = useState(() => new Set(rules.get(column)))
  const [query, search] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const values = useMemo(() => pageValues(data, fields, rules, column), [data, fields, rules, column])
  const shown = useMemo(() => {
    const q = query.toLowerCase()
    return q ? values.filter((v) => v.label.toLowerCase().includes(q)) : values
  }, [query, values])
  const matches = values.reduce((n, v) => n + (picked.has(v.key) ? v.count : 0), 0)
  const virtual = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 34,
    overscan: 6,
  })
  useLayoutEffect(() => {
    scroll.current!.scrollTop = 0
  }, [shown])
  function toggle(key: ValueKey) {
    const next = new Set(picked)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    set(next)
  }
  const all = shown.length > 0 && shown.every((v) => picked.has(v.key))
  function pickVisible() {
    const next = new Set(picked)
    for (const v of shown) {
      if (all) next.delete(v.key)
      else next.add(v.key)
    }
    set(next)
  }
  const confirm = () => {
    if (picked.size) apply(column, picked)
  }
  return (
    <Modal
      title={tr('本页按值筛选') + ' · #' + (column + 1) + ' ' + fields[column].name}
      css="page-filter"
      width={515}
      onClose={close}
      icon={Filter}
      footer={
        <>
          <span className="grow muted" role="status">
            {tr('已选 {0} 项，匹配 {1} 行', picked.size, matches)}
          </span>
          <Button onClick={close}>{tr('取消')}</Button>
          <Button tone="primary" disabled={!picked.size} icon={Check} onClick={confirm}>
            {tr('应用')}
          </Button>
        </>
      }
    >
      <div className="input-icon">
        <Search size={15} />
        <input
          ref={input}
          autoFocus
          value={query}
          onChange={(e) => search(e.target.value)}
          aria-label={tr('搜索列值')}
          placeholder={tr('搜索列值')}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.key !== 'Enter') return
            e.preventDefault()
            if (e.ctrlKey || e.metaKey) confirm()
            else if (shown.length === 1) toggle(shown[0].key)
            else pickVisible()
          }}
        />
        {query && (
          <button
            title={tr('清空搜索')}
            onClick={() => {
              search('')
              input.current?.focus()
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>
      <div className="page-filter-tools">
        <Button small tone="ghost" disabled={!shown.length} onClick={pickVisible}>
          {all ? tr('取消勾选匹配项') : tr('勾选全部匹配项')}
        </Button>
        <Button small tone="ghost" onClick={() => set(new Set())} disabled={!picked.size}>
          {tr('清空勾选')}
        </Button>
        <span className="grow" />
        {rules.has(column) && (
          <Button small icon={FilterX} tone="ghost" onClick={() => apply(column)}>
            {tr('移除此列筛选')}
          </Button>
        )}
      </div>
      <div className="page-value-header">
        <span>
          {tr('值')} · {shown.length}
        </span>
        <span>{tr('行数')}</span>
      </div>
      <div
        ref={scroll}
        className="page-value-list"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            confirm()
          }
        }}
      >
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map(({ index, start, size }) => {
            const { key, label, count } = shown[index]
            const special = key == null || key === ''
            return (
              <label
                className={cx('page-filter-option', picked.has(key) && 'picked')}
                key={index}
                style={{ top: start, height: size }}
              >
                <input type="checkbox" checked={picked.has(key)} onChange={() => toggle(key)} />
                <span
                  title={label.slice(0, 1000)}
                  className={cx('grow truncate', special && 'special-value')}
                >
                  {label.slice(0, 600)}
                </span>
                <small>{count}</small>
              </label>
            )
          })}
        </div>
        {!shown.length && <p className="muted">{tr('无匹配')}</p>}
      </div>
      <p className="muted">{tr('仅筛选当前页，包含暂存更改。翻页、刷新或重新排序时清除。')}</p>
    </Modal>
  )
}

const empty: PageFilters = new Map()
export function usePageFilters(data: GridRow[], fields: Field[], scope: object) {
  const [state, setState] = useState<{ scope: object; rules: PageFilters; column?: number }>()
  const rules = scope === state?.scope ? state.rules : empty
  const column = scope === state?.scope ? state.column : undefined
  const rows = useMemo(() => pageFilterRows(data, fields, rules), [data, fields, rules])
  const hiddenChanges = useMemo(
    () =>
      rules.size
        ? data.reduce((n, r) => n + Number(!!r.change), 0) - rows.reduce((n, r) => n + Number(!!r.change), 0)
        : 0,
    [data, rows, rules],
  )
  const reset = () => setState(undefined)
  useLayoutEffect(() => {
    if (state && state.scope !== scope) reset()
  }, [state, scope])
  function apply(i: number, values?: Set<ValueKey>) {
    const next = new Map(rules)
    if (values?.size) next.set(i, values)
    else next.delete(i)
    if (next.size) setState({ scope, rules: next })
    else reset()
  }
  const open = (i: number) => setState({ scope, rules, column: i })
  const action = (i: number, row?: GridRow): MenuEntry => ({
    text: row ? tr('按此值筛选本页') : tr('本页按值筛选'),
    icon: Filter,
    disabled: !data.length || binaryField(fields[i]),
    run: () => (row ? apply(i, new Set([valueKey(row, fields[i], i)])) : open(i)),
  })
  const dialog = column !== undefined && fields[column] && (
    <PageValueFilter
      data={data}
      fields={fields}
      rules={rules}
      column={column}
      apply={apply}
      close={() => setState({ scope, rules })}
    />
  )
  const strip = rules.size > 0 && (
    <div className="page-filter-strip">
      <span className="page-filter-total" role="status">
        {tr('本页 {0} / {1} 行', rows.length, data.length)}
      </span>
      <div className="page-filter-tags">
        {Array.from(rules, ([i, values]) => {
          const label = '#' + (i + 1) + ' ' + fields[i].name
          const detail =
            values.size === 1
              ? keyLabel(values.values().next().value).slice(0, 100)
              : tr('{0} 项', values.size)
          return (
            <span className="page-filter-tag" key={i}>
              <button className="truncate" title={label + ' · ' + detail} onClick={() => open(i)}>
                {label} · {detail}
              </button>
              <button title={tr('移除此列筛选') + ' · ' + label} onClick={() => apply(i)}>
                <X size={12} />
              </button>
            </span>
          )
        })}
      </div>
      {hiddenChanges > 0 && (
        <span className="page-filter-warning">{tr('含 {0} 行隐藏的暂存更改', hiddenChanges)}</span>
      )}
      <IconButton small icon={FilterX} title={tr('清空本页筛选')} onClick={reset} />
    </div>
  )
  return { rows, rules, active: rules.size > 0, dialog, strip, action, open, reset }
}
