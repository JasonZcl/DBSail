import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, Braces, Check, Copy, Edit3, Search, Sigma, WrapText, X } from 'lucide-react'
import { columnCount, rowCount, shortcut, tr } from '../../../shared/i18n'
import { formatJson } from '../../../shared/jsonText'
import type { Cell, Column, Engine } from '../../../shared/model'
import { asCell } from '../../../shared/sql/statements'
import { message } from '../../api'
import { Button, IconButton, Modal, cx, drag } from '../../primitives'
import { ask, copyText } from '../../state'
import { valText } from '../gridLogic'
import { isDefault, statEntries, statsTsv, type Block, type GridField, type GridRow } from '../gridSelection'
import type { useSelectionStats } from '../useGridSelection'
import { valueMatches } from './valueSearch'
import './gridInspector.css'

type Scope = ReturnType<typeof useSelectionStats>
export type InspectorMode = 'value' | 'record' | 'aggregate'

const dimensions = (block: Block) => rowCount(block.rows.length) + ' × ' + columnCount(block.fields.length)
const rawValue = (row: GridRow, field: GridField) =>
  isDefault(row, field) ? 'DEFAULT' : valText(row.cells[field.i])
const formatValue = (raw: string) => (/^\s*[[{]/.test(raw) ? formatJson(raw) : raw)

export function SelectionSummary({ block, scope, open }: { block: Block; scope: Scope; open: () => void }) {
  const { stats, field } = scope
  return (
    <button type="button" className="selection-summary" onClick={open} title={tr('显示聚合视图')}>
      <Sigma size={14} />
      <strong>{dimensions(block)}</strong>
      <span className="truncate" aria-live="polite">
        {field && (field.name || '#' + (field.i + 1)) + ' · '}
        {!stats
          ? tr('正在统计…')
          : stats.invalid
            ? tr('存在无效数值')
            : stats.sum !== null
              ? tr('合计') + ' ' + stats.sum + '　' + tr('平均值') + ' ' + stats.average
              : tr('非空数') +
                ' ' +
                (stats.count + stats.binary) +
                (stats.binary ? '　' + tr('二进制值') + ' ' + stats.binary : '')}
      </span>
    </button>
  )
}

function Aggregates({ block, scope }: { block: Block; scope: Scope }) {
  const { stats, field, pick } = scope
  return (
    <div className="aggregate-view">
      <div className="inspector-tools">
        {block.fields.length === 1 ? (
          <strong>{dimensions(block)}</strong>
        ) : (
          <select
            aria-label={tr('统计范围')}
            value={field?.i ?? ''}
            onChange={(e) => pick(e.target.value === '' ? undefined : Number(e.target.value))}
          >
            <option value="">
              {tr('整个选区')} · {dimensions(block)}
            </option>
            {block.fields.map((f) => (
              <option key={f.i} value={f.i}>
                #{f.i + 1} · {f.name}
              </option>
            ))}
          </select>
        )}
        <span className="grow" />
        <IconButton
          small
          icon={Copy}
          title={tr('复制聚合结果') + '  ' + shortcut('Ctrl+Shift+C')}
          disabled={!stats}
          onClick={() => stats && copyText(statsTsv(stats))}
        />
      </div>
      {stats ? (
        <div className="aggregate-body">
          {statEntries(stats).map(([label, value]) => (
            <button
              type="button"
              className="aggregate-item"
              key={label}
              onClick={() => copyText(value)}
              title={tr('复制') + ' · ' + label}
            >
              <span>{label}</span>
              <strong>{value}</strong>
              <Copy size={13} />
            </button>
          ))}
          {!!stats.invalid && (
            <p className="warning">{tr('部分数值无效或超出计算范围，已隐藏合计、平均值和极值。')}</p>
          )}
          {stats.distinct === undefined && <p>{tr('不同值超过 10 万个，已跳过去重数。')}</p>}
          {!!stats.binary && <p>{tr('二进制值只计数，已跳过去重数。')}</p>}
          <p>{tr('仅统计所选单元格。合计、平均值和极值只计算数值，点击任一指标即可复制。')}</p>
        </div>
      ) : (
        <div className="inspector-empty">{tr('正在统计…')}</div>
      )}
    </div>
  )
}

type InspectRow = { row: GridRow; field: GridField }
function RecordView({
  row,
  field,
  fields,
  select,
}: InspectRow & { fields: GridField[]; select: (j: number) => void }) {
  const [query, setQuery] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => {
    const find = query.trim().toLowerCase()
    return find
      ? fields.filter((f) => [f.name, f.type, rawValue(row, f)].some((v) => v.toLowerCase().includes(find)))
      : fields
  }, [row, fields, query])
  const list = useVirtualizer({
    count: shown.length,
    estimateSize: () => 50,
    getScrollElement: () => ref.current,
    overscan: 5,
  })
  useLayoutEffect(() => {
    const k = shown.findIndex((f) => f.i === field.i)
    if (k >= 0) list.scrollToIndex(k, { align: 'auto' })
    else if (ref.current) ref.current.scrollTop = 0
  }, [field.i, shown, list])
  return (
    <>
      <div className="input-icon record-search">
        <Search size={14} />
        <input
          type="search"
          data-inspector-find="input"
          aria-label={tr('查找字段或值')}
          placeholder={tr('查找字段或值')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && shown.length) select(shown[0].i)
          }}
        />
      </div>
      <div className="record-fields" ref={ref}>
        {!shown.length && <div className="inspector-empty">{tr('没有匹配的内容')}</div>}
        <div style={{ height: list.getTotalSize() }}>
          {list.getVirtualItems().map(({ index, start, size }) => {
            const f = shown[index]
            const text = rawValue(row, f)
            const empty = row.cells[f.i] === null || text === ''
            return (
              <button
                type="button"
                className="record-field"
                key={f.i}
                data-field-index={f.i}
                style={{ top: start, height: size }}
                aria-pressed={f.i === field.i}
                title={f.name + ' · ' + f.type + '\n' + text.slice(0, 600)}
                onClick={() => select(f.i)}
              >
                <span className="record-label">
                  <strong className="truncate">{f.name || '#' + (f.i + 1)}</strong>
                  <small className="truncate">
                    #{f.i + 1} · {f.type}
                  </small>
                </span>
                <span className={cx('truncate', empty && 'null-cell')}>
                  {text === '' ? tr('空字符串') : text.slice(0, 500)}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}

function ValueView({ row, field, edit }: InspectRow & { edit?: () => void }) {
  const [wrap, setWrap] = useState(true)
  const [formatted, setFormatted] = useState(true)
  const raw = rawValue(row, field)
  const pretty = useMemo(() => formatValue(raw), [raw])
  const special = row.cells[field.i] === null || raw === ''
  const text = raw === '' ? tr('空字符串') : formatted ? pretty : raw
  const [term, search] = useState<string>()
  const [current, choose] = useState(0)
  const content = useRef<HTMLPreElement>(null)
  const matches = useMemo(() => valueMatches(text, term ?? ''), [text, term])
  const index = current < matches.count ? current : 0
  const at = matches.position(index)
  const step = (by: number) => {
    if (matches.count) choose((index + by + matches.count) % matches.count)
  }
  useLayoutEffect(() => choose(0), [row.index, field.i, matches])
  useLayoutEffect(() => {
    const el = content.current
    const mark = el?.querySelector('mark')
    if (!el || !mark) return
    const reveal = () => mark.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(el)
    return () => observer.disconnect()
  }, [at, matches, row.index, field.i, wrap])
  const closeSearch = () => {
    search(undefined)
    content.current?.focus({ preventScroll: true })
  }
  return (
    <>
      <div className="inspector-tools">
        <div className="inspector-label">
          <strong className="truncate" title={field.name}>
            {field.name || '#' + (field.i + 1)}
          </strong>
          <small className="truncate" title={field.type}>
            #{field.i + 1} · {field.type}
            {!edit && ' · ' + tr('只读')}
          </small>
        </div>
        <IconButton
          small
          icon={Search}
          title={tr('在值中查找') + '  ' + shortcut('Ctrl+F')}
          data-inspector-find={term === undefined ? 'toggle' : undefined}
          aria-pressed={term !== undefined}
          onClick={() => (term === undefined ? search('') : closeSearch())}
        />
        {pretty !== raw && (
          <IconButton
            small
            icon={Braces}
            title={tr('格式化 JSON')}
            aria-pressed={formatted}
            tone={formatted ? 'soft' : 'ghost'}
            onClick={() => setFormatted(!formatted)}
          />
        )}
        <IconButton
          small
          icon={WrapText}
          title={tr('自动换行')}
          aria-pressed={wrap}
          tone={wrap ? 'soft' : 'ghost'}
          onClick={() => setWrap(!wrap)}
        />
        <IconButton small icon={Copy} title={tr('复制原始值')} onClick={() => copyText(raw)} />
        {edit && <IconButton small icon={Edit3} title={tr('编辑单元格')} onClick={edit} />}
      </div>
      {term !== undefined && (
        <div className="value-find">
          <input
            type="text"
            autoFocus
            spellCheck={false}
            aria-label={tr('在值中查找')}
            data-inspector-find="input"
            placeholder={tr('区分大小写')}
            title={tr('区分大小写')}
            value={term}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                step(e.shiftKey ? -1 : 1)
              } else if (e.key === 'Escape' && !e.shiftKey) {
                e.preventDefault()
                closeSearch()
              }
            }}
          />
          <span className="muted" aria-live="polite">
            {term ? (matches.count ? index + 1 + '/' + matches.count : '0/0') : ''}
          </span>
          <IconButton
            small
            icon={ArrowUp}
            title={tr('上一个匹配')}
            disabled={!matches.count}
            onClick={() => step(-1)}
          />
          <IconButton
            small
            icon={ArrowDown}
            title={tr('下一个匹配')}
            disabled={!matches.count}
            onClick={() => step(1)}
          />
          <IconButton small icon={X} title={tr('关闭查找')} onClick={closeSearch} />
        </div>
      )}
      <pre
        ref={content}
        className={cx('inspector-value', wrap && 'wrap', special && 'special')}
        tabIndex={0}
        key={row.index + ':' + field.i}
        aria-label={field.name}
      >
        {at < 0 ? (
          text
        ) : (
          <>
            {text.slice(0, at)}
            <mark>{term}</mark>
            {text.slice(at + (term?.length ?? 0))}
          </>
        )}
      </pre>
    </>
  )
}

interface InspectorProps {
  mode: InspectorMode
  show: (mode?: InspectorMode) => void
  fields: GridField[]
  rows: GridRow[]
  field?: GridField
  row?: GridRow
  offset: number
  select: (row: GridRow, j: number) => void
  edit?: () => void
  block?: Block
  scope: Scope
}

export function GridInspector({
  mode,
  show,
  fields,
  rows,
  field,
  row,
  offset,
  select,
  edit,
  block,
  scope,
}: InspectorProps) {
  const [width, resize] = useState<number>()
  const index = row ? rows.indexOf(row) : -1
  const modes = { value: tr('值'), record: tr('记录'), aggregate: tr('聚合') }
  return (
    <aside
      className="grid-inspector"
      aria-label={tr('值编辑器')}
      style={{ width }}
      onKeyDown={(e) => {
        if (
          mode === 'aggregate' &&
          scope.stats &&
          (e.ctrlKey || e.metaKey) &&
          e.shiftKey &&
          e.key.toLowerCase() === 'c'
        ) {
          e.preventDefault()
          void copyText(statsTsv(scope.stats))
        }
        if (e.shiftKey && e.key === 'Escape') {
          e.preventDefault()
          show()
        }
      }}
    >
      <div
        className="inspector-splitter"
        onDoubleClick={() => resize(undefined)}
        onPointerDown={(e) => {
          const el = e.currentTarget.parentElement!
          const before = el.offsetWidth
          const max = el.parentElement!.clientWidth * 0.65
          drag(e, (dx) => resize(Math.max(250, Math.min(max, before - dx))))
        }}
      />
      <div className="inspector-tabs">
        {(Object.keys(modes) as InspectorMode[]).map((key) => (
          <button type="button" key={key} aria-pressed={mode === key} onClick={() => show(key)}>
            {modes[key]}
          </button>
        ))}
        <span className="grow" />
        <IconButton
          small
          icon={X}
          title={tr('隐藏值编辑器') + '  ' + shortcut('Shift+Esc')}
          onClick={() => show()}
        />
      </div>
      {mode === 'aggregate' && block ? (
        <Aggregates scope={scope} block={block} />
      ) : !row || !field || mode === 'aggregate' ? (
        <div className="inspector-empty">{tr('在表格中选择单元格')}</div>
      ) : (
        <>
          <div className="inspector-row">
            <span>
              {tr('行号')} {row.index < 0 ? '+' + -row.index : offset + row.index + 1}
            </span>
            <span className="grow" />
            <IconButton
              small
              icon={ArrowUp}
              title={tr('上一行')}
              disabled={index <= 0}
              onClick={() => select(rows[index - 1], field.i)}
            />
            <IconButton
              small
              icon={ArrowDown}
              title={tr('下一行')}
              disabled={index < 0 || index + 1 >= rows.length}
              onClick={() => select(rows[index + 1], field.i)}
            />
          </div>
          {mode === 'record' ? (
            <RecordView field={field} row={row} fields={fields} select={(j) => select(row, j)} />
          ) : (
            <ValueView field={field} row={row} edit={edit} />
          )}
        </>
      )}
    </aside>
  )
}

// Keep a multiline draft in a focus-trapped dialog. Selecting another record
// or refreshing the grid must never apply the draft to a different row.
export function GridValueModal({
  column,
  value,
  missing,
  engine,
  save,
  close,
}: {
  column: Column
  value: Cell
  missing: boolean
  engine: Engine
  save: (value: Cell) => boolean
  close: () => void
}) {
  const original = String(value ?? '')
  const [draft, setDraft] = useState(original)
  const [error, setError] = useState('')
  const [nil, setNil] = useState(!missing && value === null)
  const changed = missing || (nil ? value !== null : value === null || draft !== original)
  const confirmClose = async () => {
    if (
      !changed ||
      (missing && !nil && !draft) ||
      (await ask({ title: tr('放弃尚未暂存的值？'), accept: tr('放弃修改'), danger: true }))
    )
      close()
  }
  function apply() {
    if (!changed) return
    try {
      const text =
        /\r\n/.test(original) && !/(^|[^\r])\n/.test(original) ? draft.replace(/\r?\n/g, '\r\n') : draft
      const next = nil ? null : asCell(column, text, engine)
      if (save(next)) close()
    } catch (err) {
      setError(message(err))
    }
  }
  return (
    <Modal
      title={tr('编辑单元格') + ' · ' + column.name}
      icon={Edit3}
      width={640}
      onClose={confirmClose}
      footer={
        <>
          <small className="grow">{tr('暂存后可预览 SQL 并撤销')}</small>
          <Button onClick={confirmClose}>{tr('取消')}</Button>
          <Button tone="primary" icon={Check} disabled={!changed} onClick={apply}>
            {tr('暂存')}
          </Button>
        </>
      }
    >
      <div className="grid-value-edit">
        <div className="inspector-tools">
          <span className="muted truncate">
            {column.type}
            {missing && ' · DEFAULT'}
          </span>
          <span className="grow" />
          {column.nullable && (
            <label>
              <input
                type="checkbox"
                checked={nil}
                onChange={(e) => {
                  setNil(e.target.checked)
                  setError('')
                }}
              />{' '}
              NULL
            </label>
          )}
        </div>
        <textarea
          spellCheck={false}
          autoFocus={!nil}
          aria-label={tr('值')}
          disabled={nil}
          placeholder={nil ? 'NULL' : tr('留空表示空字符串')}
          value={nil ? '' : draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setError('')
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              apply()
            }
          }}
        />
        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  )
}
