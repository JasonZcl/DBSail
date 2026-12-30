import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, CaseSensitive, ScanSearch, WholeWord, X } from 'lucide-react'
import { shortcut, tr } from '../../../shared/i18n'
import { IconButton, cx } from '../../primitives'
import type { Block, GridRow } from '../gridSelection'
import { openModal } from '../../state'
import { findCells, matchExcerpt, findScope, type FindOptions, type FindScope } from './pageSearch'
import { useGridTask } from '../useGridTask'
import './gridTools.css'

const initial: FindOptions = { text: '', mode: 'text', sensitive: false, exact: false, scope: 'page' }

export function useGridFind(
  { rows, fields }: Block,
  reveal: (row: GridRow, j: number, focus: boolean) => void,
  focusGrid: () => void,
  initialBlock?: Block,
) {
  const [options, set] = useState<FindOptions>()
  const [selection, capture] = useState<FindScope>()
  const [index, select] = useState(0)
  const bar = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef(false)
  const search = options && (options.text || options.mode !== 'text')
  const job = useMemo(
    () => (search && options ? () => findCells({ rows, fields }, options, selection) : undefined),
    [search, rows, fields, options, selection],
  )
  const result = useGridTask(job)
  const count = result?.positions.length ?? 0
  const current = index < count ? index : 0

  function go(i: number) {
    const n = result?.positions[i]
    if (n === undefined) return
    select(i)
    reveal(rows[Math.floor(n / fields.length)], fields[n % fields.length].i, false)
  }
  function step(back: boolean) {
    if (count) go((current + (back ? -1 : 1) + count) % count)
  }
  useEffect(() => {
    // An edit, resize or undo must never redirect the next keyboard edit.
    if (result && pending.current) {
      pending.current = false
      if (bar.current?.contains(document.activeElement)) go(0)
    }
  }, [result])
  useEffect(() => {
    if (typeof options?.scope === 'number' && !fields.some((f) => f.i === options.scope))
      set({ ...options, scope: 'page' })
  }, [fields, options])

  function open(block?: Block, column?: number) {
    if (!options || block || column !== undefined) {
      capture(findScope(block))
      select(0)
      pending.current = true
      set({ ...(options ?? initial), scope: column ?? (block ? 'selection' : 'page') })
    }
    if (!input.current?.disabled) {
      input.current?.focus()
      input.current?.select()
    } else bar.current?.querySelector('select')?.focus()
  }
  function close(focus = true) {
    pending.current = false
    set(undefined)
    capture(undefined)
    if (focus) focusGrid()
  }
  function update(part: Partial<FindOptions>) {
    pending.current = true
    select(0)
    set({ ...options!, ...part })
  }
  function keyboard(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return false
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      open(options ? undefined : initialBlock)
      return true
    }
    if (!options || e.ctrlKey || e.metaKey || e.altKey) return false
    if (e.key === 'F3' || (e.key === 'Enter' && e.target === input.current)) {
      e.preventDefault()
      step(e.shiftKey)
      return true
    }
    if (e.key === 'Escape' && !e.shiftKey) {
      e.preventDefault()
      close()
      return true
    }
    return false
  }
  const text = options?.mode === 'text'
  const hit = result?.positions[current]
  const excerpt = useMemo(() => {
    if (hit === undefined || !options) return
    const field = fields[hit % fields.length],
      row = rows[Math.floor(hit / fields.length)]
    const value = row.cells[field.i]
    if (typeof value !== 'string') return
    const snippet = matchExcerpt(value, options)
    return snippet && { ...snippet, value, field }
  }, [options, rows, fields, hit])
  const content = options && (
    <>
      <div className="grid-find" role="search" ref={bar} aria-label={tr('在当前页查找')} onKeyDown={keyboard}>
        <div className="input-icon">
          <ScanSearch size={15} />
          <input
            ref={input}
            autoFocus
            value={text ? options.text : ''}
            maxLength={4096}
            disabled={!text}
            aria-label={tr('在当前页查找')}
            placeholder={tr('在当前页查找')}
            title={tr('只查找当前页可见列的原始值，包含暂存更改，不会重新查询。')}
            onChange={(e) => update({ text: e.target.value })}
          />
          <span className={cx('grid-hit-count', result && !count && 'danger-text')} role="status">
            {result ? (count ? `${current + 1} / ${count}` : tr('无匹配')) : search ? '…' : ''}
          </span>
        </div>
        <select
          aria-label={tr('查找内容')}
          value={options.mode}
          onChange={(e) => update({ mode: e.target.value as FindOptions['mode'] })}
        >
          <option value="text">{tr('文本')}</option>
          <option value="null">NULL</option>
          <option value="blank">{tr('空字符串')}</option>
          <option value="default">DEFAULT</option>
        </select>
        <select
          aria-label={tr('查找范围')}
          value={options.scope}
          onChange={(e) => {
            const v = e.target.value
            update({ scope: v === 'page' || v === 'selection' ? v : Number(v) })
          }}
        >
          <option value="page">{tr('可见列')}</option>
          {selection && <option value="selection">{tr('初始选区')}</option>}
          {fields.map((f) => (
            <option key={f.i} value={f.i}>
              #{f.i + 1} · {f.name}
            </option>
          ))}
        </select>
        <IconButton
          small
          icon={CaseSensitive}
          disabled={!text}
          title={tr('区分大小写')}
          aria-pressed={options.sensitive}
          tone={options.sensitive ? 'soft' : 'ghost'}
          onClick={() => update({ sensitive: !options.sensitive })}
        />
        <IconButton
          small
          icon={WholeWord}
          disabled={!text}
          title={tr('匹配整个单元格')}
          aria-pressed={options.exact}
          tone={options.exact ? 'soft' : 'ghost'}
          onClick={() => update({ exact: !options.exact })}
        />
        <IconButton
          small
          icon={ArrowUp}
          title={tr('上一个匹配') + '  ' + shortcut('Shift+Enter')}
          disabled={!count}
          onClick={() => step(true)}
        />
        <IconButton
          small
          icon={ArrowDown}
          title={tr('下一个匹配') + '  Enter'}
          disabled={!count}
          onClick={() => step(false)}
        />
        <IconButton small icon={X} title={tr('关闭查找') + '  Esc'} onClick={() => close()} />
      </div>
      {excerpt && (
        <button
          type="button"
          className="grid-find-excerpt"
          title={tr('查看完整值')}
          onKeyDown={keyboard}
          onClick={() => openModal({ kind: 'value', title: excerpt.field.name, value: excerpt.value })}
        >
          <strong className="truncate">{excerpt.field.name || '#' + (excerpt.field.i + 1)}</strong>
          <span className="truncate">
            {excerpt.prefix}
            <mark>{excerpt.hit}</mark>
            {excerpt.suffix}
          </span>
        </button>
      )}
    </>
  )
  return {
    showing: !!options,
    content,
    open,
    close,
    keyboard,
    highlight(row: number, column: number) {
      if (!result) return
      const pos = row * fields.length + column
      if (result.mask[pos]) return result.positions[current] === pos ? 'find-current' : 'find-hit'
    },
  }
}
