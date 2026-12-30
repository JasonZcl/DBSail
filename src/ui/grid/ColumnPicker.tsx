import { useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowRight, Columns3, Search, X } from 'lucide-react'
import type { Column, Field } from '../../shared/model'
import { tr } from '../../shared/i18n'
import { matchingColumns } from './gridColumns'
import { Button, cx, MatchedText, Modal } from '../primitives'

const rowHeight = 44

export function ColumnPicker({
  fields,
  hidden,
  current,
  close,
  apply,
}: {
  fields: Field[]
  hidden: Set<number>
  current?: number
  close: () => void
  apply: (hidden: Set<number>, target?: number) => void
}) {
  const [draft, setDraft] = useState(hidden)
  const [input, setInput] = useState('')
  const [cursor, setCursor] = useState(current ?? 0)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const matches = useMemo(() => matchingColumns(fields, input, true), [fields, input])
  const term = input.trim()
  const visible = fields.length - draft.size
  const rows = useVirtualizer({
    count: matches.length,
    getScrollElement: () => list.current,
    estimateSize: () => rowHeight,
    initialOffset: Math.max(0, (current ?? 0) - 3) * rowHeight,
    overscan: 4,
  })
  function filter(value: string) {
    setInput(value)
    setCursor(0)
    if (list.current) list.current.scrollTop = 0
  }
  function go(index: number) {
    const next = new Set(draft)
    next.delete(index)
    apply(next, index)
  }
  function toggle(index: number) {
    const next = new Set(draft)
    if (next.has(index)) next.delete(index)
    else if (visible > 1) next.add(index)
    setDraft(next)
  }
  return (
    <Modal
      title={tr('定位与显示列')}
      icon={Columns3}
      width={570}
      css="column-picker"
      onClose={close}
      footer={
        <>
          <small className="muted grow">{tr('已显示 {0} / {1} 列', visible, fields.length)}</small>
          <Button onClick={close}>{tr('取消')}</Button>
          <Button tone="primary" onClick={() => apply(draft)}>
            {tr('应用')}
          </Button>
        </>
      }
    >
      <div className="input-icon">
        <Search size={15} />
        <input
          autoFocus
          ref={search}
          aria-label={tr('查找列')}
          placeholder={tr('列名、类型、备注或 #序号')}
          value={input}
          onChange={(e) => filter(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !matches.length) return
            if (e.key === 'Enter') {
              e.preventDefault()
              go(matches[cursor])
              return
            }
            const page = Math.max(1, Math.floor((list.current?.clientHeight ?? 0) / rowHeight))
            let next = cursor
            if (e.key === 'ArrowDown') next++
            else if (e.key === 'ArrowUp') next--
            else if (e.key === 'PageDown') next += page
            else if (e.key === 'PageUp') next -= page
            else if (!input && e.key === 'Home') next = 0
            else if (!input && e.key === 'End') next = matches.length - 1
            else return
            e.preventDefault()
            next = Math.max(0, Math.min(matches.length - 1, next))
            setCursor(next)
            rows.scrollToIndex(next, { align: 'auto' })
          }}
        />
        {input && (
          <button
            title={tr('清空搜索')}
            onClick={() => {
              filter('')
              search.current?.focus()
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>
      <div className="row column-picker-tools">
        <small className="muted grow" aria-live="polite">
          {tr('匹配 {0} 项', matches.length)}
        </small>
        <Button small tone="ghost" disabled={!draft.size} onClick={() => setDraft(new Set())}>
          {tr('显示全部列')}
        </Button>
        <Button
          small
          tone="ghost"
          disabled={!term || !matches.length}
          onClick={() => {
            const mask = new Set(fields.keys())
            for (const i of matches) mask.delete(i)
            setDraft(mask)
          }}
        >
          {tr('只显示匹配列')}
        </Button>
      </div>
      <div className="column-list" ref={list}>
        {!matches.length && <div className="column-empty muted">{tr('没有匹配的列')}</div>}
        <div style={{ height: rows.getTotalSize() }}>
          {rows.getVirtualItems().map(({ index, start }) => {
            const i = matches[index]
            const field = fields[i] as Column
            const checked = !draft.has(i)
            return (
              <div
                key={i}
                className={cx('column-option', cursor === index && 'current')}
                style={{ top: start, height: rowHeight }}
              >
                <input
                  type="checkbox"
                  aria-label={tr('显示第 {0} 列 · {1}', i + 1, field.name)}
                  checked={checked}
                  disabled={checked && visible === 1}
                  onChange={() => toggle(i)}
                />
                <button
                  title={tr('定位第 {0} 列 · {1}', i + 1, field.name)}
                  onClick={() => go(i)}
                  onFocus={() => setCursor(index)}
                >
                  <small>#{i + 1}</small>
                  <span>
                    <b className="truncate">
                      <MatchedText value={field.name} term={term} />
                    </b>
                    {field.comment && (
                      <small className="truncate">
                        <MatchedText value={field.comment} term={term} />
                      </small>
                    )}
                  </span>
                  <code className="truncate">
                    <MatchedText value={field.type} term={term} />
                  </code>
                  <ArrowRight size={14} />
                </button>
              </div>
            )
          })}
        </div>
      </div>
      <div className="muted column-picker-hint">
        {tr('勾选要显示的列。按 ↑ ↓ 选择，回车定位并显示该列。')}
      </div>
    </Modal>
  )
}
