import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Copy, Diff, MapPin, Pin, Search, TableProperties } from 'lucide-react'
import { binaryField } from '../../../shared/sql/results'
import { columnCount, rowCount, tr } from '../../../shared/i18n'
import { Button, IconButton, Modal, cx } from '../../primitives'
import { copyText } from '../../state'
import { gridRange } from '../gridColumns'
import type { Block, GridField, GridRow } from '../gridSelection'
import { useGridTask } from '../useGridTask'
import {
  differentFields,
  fieldName,
  recordNumber,
  sameValue,
  transposeTsv,
  valueAt,
  type Address,
  type Pair,
} from './gridCompare'

type Props = {
  page: Block
  selection?: Block
  offset: number
  close: () => void
  locate: (address: Address) => void
  compare: (pair: Pair) => void
}
const gutter = 195,
  header = 38,
  height = 45

export function TransposeGrid(props: Props) {
  const [useSelection, toggle] = useState(!!props.selection)
  const block = useSelection && props.selection ? props.selection : props.page
  return <TransposeView {...props} key={Number(useSelection)} block={block} toggle={toggle} />
}

function TransposeView({
  block,
  selection,
  offset,
  toggle,
  locate,
  compare,
  close,
}: Props & { block: Block; toggle: (selected: boolean) => void }) {
  const [term, search] = useState('')
  const [onlyDiff, differences] = useState(false)
  const [base, fix] = useState(block.rows[0])
  const [current, pick] = useState<Address>()
  const scroll = useRef<HTMLDivElement>(null)
  const filter = useRef<HTMLInputElement>(null)
  const [width, size] = useState(0)
  const rows = useMemo(() => [base, ...block.rows.filter((r) => r !== base)], [block.rows, base])
  const pending = useMemo(() => (onlyDiff ? () => differentFields(block) : undefined), [onlyDiff, block])
  const changed = useGridTask(pending)
  const fields = useMemo(() => {
    const needle = term.trim().toLowerCase()
    return block.fields.filter(
      (f) =>
        (!onlyDiff || changed?.has(f.i)) &&
        (!needle || fieldName(f).toLowerCase().includes(needle) || f.type.toLowerCase().includes(needle)),
    )
  }, [block.fields, term, onlyDiff, changed])
  const active = current && fields.includes(current.field) ? current : undefined
  const pinned = width >= 650
  const cellWidth = Math.max(210, Math.floor((width - gutter - 1) / rows.length))
  const vertical = useVirtualizer({
    count: fields.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => height,
    paddingStart: header,
    scrollPaddingStart: header,
    overscan: 6,
  })
  const horizontal = useVirtualizer({
    horizontal: true,
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => cellWidth,
    paddingStart: gutter,
    scrollPaddingStart: gutter + (pinned ? cellWidth : 0),
    overscan: 3,
    rangeExtractor: useMemo(() => gridRange(-1, pinned), [pinned]),
  })
  useLayoutEffect(() => {
    const el = scroll.current!
    const measure = () => size(el.clientWidth)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    horizontal.measure()
  }, [horizontal, cellWidth])
  useLayoutEffect(() => {
    scroll.current!.scrollTop = 0
  }, [fields])
  function select(row: GridRow, field: GridField) {
    pick({ row, field })
    scroll.current?.focus({ preventScroll: true })
  }
  function keyboard(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      filter.current?.focus()
      filter.current?.select()
      return
    }
    if (!fields.length || e.target !== scroll.current) return
    if (active && e.key === 'Enter') {
      e.preventDefault()
      locate(active)
    } else if (active && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      const v = valueAt(active.row, active.field)
      if (v.kind !== 'binary') void copyText(v.text)
    } else if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      let i = active ? fields.indexOf(active.field) : 0,
        j = active ? rows.indexOf(active.row) : 0
      if (active && e.key === 'ArrowDown') i = Math.min(i + 1, fields.length - 1)
      if (active && e.key === 'ArrowUp') i = Math.max(i - 1, 0)
      if (active && e.key === 'ArrowRight') j = Math.min(j + 1, rows.length - 1)
      if (active && e.key === 'ArrowLeft') j = Math.max(j - 1, 0)
      if (e.key === 'Home') j = 0
      if (e.key === 'End') j = rows.length - 1
      select(rows[j], fields[i])
      vertical.scrollToIndex(i)
      if (j || !pinned) horizontal.scrollToIndex(j)
      else scroll.current!.scrollLeft = 0
    }
  }
  const columns = horizontal.getVirtualItems().map(({ start, size, index }) => ({
    row: rows[index],
    index,
    style: { left: start, width: size },
    fixed: pinned && index === 0,
  }))
  const heading = (row: GridRow) => '# ' + recordNumber(row, offset)
  const preview = active && valueAt(active.row, active.field)
  const binary = block.fields.some(binaryField)
  return (
    <Modal
      title={tr('转置查看')}
      width={1140}
      icon={TableProperties}
      onClose={close}
      css="transpose-dialog"
      footer={
        <>
          <span className="muted grow truncate">{tr('只读 · 双击或按 Enter 返回原单元格')}</span>
          <Button
            small
            icon={Diff}
            disabled={!active || active.row === base || preview?.kind === 'binary'}
            onClick={() => active && compare([{ row: base, field: active.field }, active])}
          >
            {tr('与对照行比较')}
          </Button>
          <Button small icon={MapPin} disabled={!active} onClick={() => active && locate(active)}>
            {tr('在表格中定位')}
          </Button>
          <Button small onClick={close}>
            {tr('关闭')}
          </Button>
        </>
      }
    >
      <div className="transpose-body" onKeyDown={keyboard}>
        <div className="transpose-tools">
          <div className="input-icon">
            <Search size={14} />
            <input
              ref={filter}
              autoFocus
              value={term}
              aria-label={tr('查找字段')}
              placeholder={tr('查找字段')}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          {selection && (
            <select
              aria-label={tr('转置范围')}
              value={block === selection ? 'selected' : 'page'}
              onChange={(e) => toggle(e.target.value === 'selected')}
            >
              <option value="selected">{tr('初始选区')}</option>
              <option value="page">{tr('当前页')}</option>
            </select>
          )}
          <Button
            small
            icon={Diff}
            disabled={rows.length < 2}
            aria-pressed={onlyDiff}
            tone={onlyDiff ? 'soft' : 'ghost'}
            onClick={() => differences(!onlyDiff)}
          >
            {tr('只看差异')}
          </Button>
          <span className="muted grow truncate" role="status">
            {onlyDiff && !changed
              ? tr('正在比较…')
              : rowCount(rows.length) + ' · ' + columnCount(fields.length)}
            {binary && ' · ' + tr('二进制预览不参与比较')}
          </span>
          <IconButton
            small
            title={tr('复制转置数据（含表头）')}
            icon={Copy}
            disabled={!fields.length}
            onClick={() => void copyText(transposeTsv({ fields, rows }, offset))}
          />
        </div>
        <div
          className="transpose-scroll"
          ref={scroll}
          role="grid"
          aria-label={tr('转置查看')}
          aria-readonly
          aria-colcount={rows.length + 1}
          aria-rowcount={fields.length + 1}
          tabIndex={0}
        >
          <div
            className="transpose-content"
            style={{ width: horizontal.getTotalSize(), height: vertical.getTotalSize() }}
          >
            <div className="transpose-head" role="row" aria-rowindex={1} style={{ height: header }}>
              <div
                role="columnheader"
                className="transpose-label"
                aria-colindex={1}
                style={{ width: gutter }}
              >
                {tr('字段')}
              </div>
              {columns.map(({ row, index, style, fixed }) => (
                <button
                  key={row.index}
                  role="columnheader"
                  aria-colindex={index + 2}
                  style={style}
                  title={tr('设为对照行')}
                  className={cx('transpose-heading', fixed && 'fixed', row === base && 'baseline')}
                  onClick={() => {
                    fix(row)
                    scroll.current!.scrollLeft = 0
                  }}
                >
                  {row === base && <Pin size={13} />} {heading(row)}
                  {row === base && <span>{tr('对照行')}</span>}
                  {row.change && (
                    <small>{row.change.action === 'delete' ? tr('待删除') : tr('已暂存')}</small>
                  )}
                </button>
              ))}
            </div>
            {vertical.getVirtualItems().map(({ index: i, start }) => {
              const field = fields[i],
                original = valueAt(base, field)
              return (
                <div
                  className="transpose-line"
                  key={field.i}
                  role="row"
                  aria-rowindex={i + 2}
                  style={{ top: start, height }}
                >
                  <div
                    className="transpose-label"
                    role="rowheader"
                    aria-colindex={1}
                    style={{ width: gutter }}
                    title={fieldName(field)}
                  >
                    <strong className="truncate">{field.name || '#' + (field.i + 1)}</strong>
                    <small className="truncate">
                      #{field.i + 1} · {field.type}
                    </small>
                  </div>
                  {columns.map(({ row, index, style, fixed }) => {
                    const value = valueAt(row, field)
                    const selected = active?.row === row && active?.field === field
                    const label = value.kind === 'blank' ? tr('空字符串') : value.text
                    return (
                      <div
                        key={row.index}
                        role="gridcell"
                        aria-selected={selected}
                        aria-colindex={index + 2}
                        style={style}
                        className={cx(
                          'transpose-value',
                          fixed && 'fixed',
                          sameValue(original, value) === false && 'different',
                          ['null', 'default', 'blank', 'binary'].includes(value.kind) && 'special-value',
                        )}
                        title={label.slice(0, 600)}
                        onClick={() => select(row, field)}
                        onDoubleClick={() => locate({ row, field })}
                      >
                        <span className="truncate">{label.slice(0, 600)}</span>
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>
          {!fields.length && (
            <div className="transpose-empty">
              {onlyDiff && !changed
                ? tr('正在比较…')
                : onlyDiff && !term
                  ? tr('可比较的字段均相同')
                  : tr('无匹配')}
            </div>
          )}
        </div>
        <div className="transpose-detail">
          {active && preview ? (
            <>
              <strong className="truncate">
                {heading(active.row)} · {active.field.name}
              </strong>
              <span className="truncate grow">
                {preview.kind === 'blank' ? tr('空字符串') : preview.text.slice(0, 1024)}
              </span>
              <IconButton
                small
                icon={Copy}
                disabled={preview.kind === 'binary'}
                title={tr('复制原始值')}
                onClick={() => void copyText(preview.text)}
              />
            </>
          ) : (
            <span className="muted">{tr('点击行号切换对照行，突出显示不同的值。')}</span>
          )}
        </div>
      </div>
    </Modal>
  )
}
