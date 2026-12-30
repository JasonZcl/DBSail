import { objectScope, type SqlScope } from '../../shared/sql/statements'
import { tr, shortcut, rowCount, language } from '../../shared/i18n'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  ArrowUpDown,
  Binary,
  Braces,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Columns3,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Download,
  Diff,
  Edit3,
  Eraser,
  EyeOff,
  Filter,
  Grid2X2Plus,
  ScanSearch,
  Hash,
  KeyRound,
  Link2,
  ListFilter,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Undo2,
  Redo2,
  PencilLine,
  Pin,
  PinOff,
  PanelRight,
  Sigma,
  TableProperties,
  SquareCheck,
  SquareMinus,
  Search,
  Table2,
  TextCursorInput,
  Trash2,
  Type,
  Upload,
  X,
} from 'lucide-react'
import {
  type Cell,
  type Field,
  type Filter as Rule,
  type Grid,
  type Page,
  type Column,
  operators,
  MAX_SORT_COLUMNS,
  sortColumns,
  type Browse,
} from '../../shared/model'
import { asCell, isBinary, isNumeric, insertScript, isRead, splitSql } from '../../shared/sql/statements'
import { rowLinks, resultOrigin } from '../../shared/sql/joins'
import { Button, cx, drag, Empty, IconButton, vars } from '../primitives'
import {
  context,
  get,
  copyText,
  openModal,
  patchTab,
  popup,
  profileBy,
  report,
  tableBy,
  toast,
  useApp,
  type MenuEntry,
  type TableTab,
} from '../state'
import { loadTable, openTable, stage, runQuery, stageMany, undoGrid } from '../workbench'
import { binaryField, uniqueNames } from '../../shared/sql/results'
import { cycleSort, filterCells, statusTone, valText, visibleRows, widthFor, type SortKey } from './gridLogic'
import { CloneRowsModal } from './edit/CloneRowsModal'
import { skipClone } from './edit/rowClone'
import { CompareCells } from './tools/CompareCells'
import { TransposeGrid } from './tools/TransposeGrid'
import { pairFor, type Address, type Pair } from './tools/gridCompare'
import { usePageFilters } from './tools/PageValueFilter'
import { useGridFind } from './tools/GridFind'
import { SortModal } from './GridSort'
import { gutter, header, gridRange, localFilterFields } from './gridColumns'
import { useGridColumns } from './useGridColumns'
import { ColumnPicker } from './ColumnPicker'
import { GridInspector, GridValueModal, SelectionSummary, type InspectorMode } from './tools/GridInspector'
import {
  blockJson,
  blockTsv,
  cellRange,
  isDefault,
  statsTsv,
  type GridRow as Row,
  type Block,
  type Selection,
} from './gridSelection'
import { useSelectionStats, useCellDrag } from './useGridSelection'
import { rowRange, removeRows, bulkColumn } from './edit/gridEdits'
import { PasteModal } from './edit/PasteModal'
import { BatchUpdateModal, FilterModal, RowModal } from './edit/GridModals'
import { CommitModal } from './edit/CommitModal'
import { canDropField, dropField } from './edit/changeReview'

export function TypeIcon({ f, size = 14 }: { f: Field; size?: number }) {
  const Icon = (f as Column).pk
    ? KeyRound
    : isNumeric(f.type)
      ? Hash
      : /date|time/i.test(f.type)
        ? CalendarDays
        : isBinary(f.type)
          ? Binary
          : /json/i.test(f.type)
            ? Braces
            : /bool/i.test(f.type)
              ? Check
              : Type
  return <Icon size={size} className={(f as Column).pk ? 'gold' : 'type-icon'} />
}
function Display({ field, value, added }: { field: Field; value: Cell; added?: boolean }) {
  if (added) return <em className="null-cell">DEFAULT</em>
  if (value === null) return <em className="null-cell">NULL</em>
  const tone = /^(status|state|状态|订单状态)$/i.test(field.name) ? statusTone(value) : undefined
  if (typeof tone === 'string') return <span className={'pill ' + tone}>{String(value)}</span>
  if (typeof value === 'boolean') return <span className={value ? 'accent' : 'muted'}>{String(value)}</span>
  if (
    typeof value === 'number' &&
    /^(price|amount|total|sales|revenue)$/i.test(field.name) &&
    !/int/i.test(field.type) &&
    Number(value.toFixed(2)) === value
  )
    return <>{value.toFixed(2)}</>
  return <>{String(value)}</>
}
interface Props {
  grid: Grid
  profile: string
  name: string
  schema?: SqlScope
  tab?: TableTab
  drill?: (row: Cell[]) => void
  cellTone?: (row: Cell[], column: number) => string
}
export default function DataGrid({ grid, profile, name, tab, drill, cellTone, schema: sourceSchema }: Props) {
  const p = profileBy(profile)!
  const schema = tab ? objectScope(p, get().catalogs[profile]) : sourceSchema
  const table = tab ? tableBy(profile, tab.table) : undefined
  const unknownBinary =
    !!table && grid.fields.some((c, i) => c.binary && !isBinary(table.columns[i]?.type ?? ''))
  const writable =
    !unknownBinary &&
    !!tab &&
    !!table &&
    table.kind === 'table' &&
    table.transactional !== false &&
    !p.readOnly
  const editable =
    writable && table!.columns.some((c) => c.pk) && !table!.columns.some((c) => c.pk && isBinary(c.type))
  const fields = useMemo(
    () =>
      table
        ? table.columns.map((c, i) => (grid.fields[i]?.binary ? { ...c, binary: true } : c))
        : grid.fields,
    [table, grid.fields],
  )
  const filterFields = useMemo(() => (table ? fields : localFilterFields(fields)), [fields, table])
  const prefs = useApp((s) => s.prefs),
    busy = useApp((s) => !!s.jobs[profile])
  const [size, setSize] = useState(prefs.pageSize)
  const [off, setOff] = useState(0)
  const [draft, setDraft] = useState(tab?.browse.search ?? '')
  const [search, setSearch] = useState('')
  const [conditions, setConditions] = useState<Rule[]>([])
  const [localSort, setLocalSort] = useState<SortKey[]>([])
  const [selected, select] = useState<Selection>()
  const [inspector, inspect] = useState<InspectorMode>()
  const [editing, edit] = useState<{ i: number; j: number; value: string }>()
  const [modal, show] = useState<'filters' | 'commit' | 'batch' | 'columns' | 'value' | 'sort' | number>()
  const [clones, clone] = useState<Row[]>()
  const [preview, view] = useState<{ page: Block; selection?: Block; pair?: Pair }>()
  const [pasted, paste] = useState<string>()
  const [marked, mark] = useState(new Set<number>())
  const anchor = useRef<number | undefined>(undefined)
  const scroll = useRef<HTMLDivElement>(null)
  const { visible, rendered, horizontal, resize, hidden, hide, pin, pinned, reset, viewWidth } =
    useGridColumns(scroll, fields, tab, editing?.j)
  const [jump, setJump] = useState<{ column: number; row?: number }>()
  const target = tab?.columnFocus
  const lastTarget = useRef<typeof target>(undefined)
  useEffect(() => {
    if (target === lastTarget.current) return
    lastTarget.current = target
    if (!target) return
    const column = fields.findIndex((f) => f.name === target.name)
    if (column < 0) return
    if (hidden.has(column) || tab?.columnLayout?.hidden.includes(target.name)) {
      const next = new Set(hidden)
      next.delete(column)
      hide(next)
    }
    setJump({ column, row: target.row })
  }, [target, fields, hidden, hide, tab?.columnLayout])
  const filters = tab?.browse.filters ?? conditions
  const sorts = useMemo(() => {
    if (!tab) return localSort
    return sortColumns(tab.browse.sort)
      .map(({ column, desc }) => ({
        index: fields.findIndex((c) => c.name === column),
        desc,
      }))
      .filter(({ index }) => index >= 0)
  }, [fields, tab, localSort])
  const filtered = useMemo(
    () => (table ? grid.rows : filterCells(grid.rows, filterFields, search, conditions, localSort, p.engine)),
    [table, grid.rows, filterFields, search, conditions, localSort, p.engine],
  )
  const count = tab ? (grid as Page).count : filtered.length
  const offset = tab?.browse.offset ?? off
  const limit = tab?.browse.size ?? size
  const pageRows: Row[] = useMemo(
    () =>
      tab && table
        ? visibleRows(grid as Page, tab.edits, table)
        : filtered.slice(offset, offset + limit).map((cells, index) => ({ cells, index })),
    [grid, tab?.edits, table, filtered, offset, limit],
  )
  // A draft edit keeps the page identity, a new query, sort or page does not.
  const pageScope = useMemo(() => ({}), [grid, filtered, offset, limit])
  const local = usePageFilters(pageRows, fields, pageScope)
  const { rows } = local
  const line = prefs.density === 'compact' ? 29 : 35
  const editIndex = editing ? rows.findIndex((r) => r.index === editing.i) : -1
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => line,
    overscan: 9,
    scrollPaddingEnd: header,
    rangeExtractor: useMemo(() => gridRange(editIndex), [editIndex]),
  })
  useEffect(() => {
    virtual.measure()
  }, [line])
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
    select(undefined)
    mark(new Set())
    anchor.current = undefined
    paste(undefined)
    find.close(false)
    view(undefined)
    clone(undefined)
    edit(undefined)
  }, [pageScope, local.rules])
  useEffect(() => {
    if (tab) setDraft(tab.browse.search)
  }, [tab?.browse.search])
  const active = selected && rows.find((r) => r.index === selected.i)
  useEffect(() => {
    // An inline edit, undo or redo can move a row out of a local filter.
    // Never carry a hidden selection into a later paste or delete.
    if (!local.active) return
    const ids = new Set(rows.map((r) => r.index))
    if (selected?.i !== undefined && !ids.has(selected.i)) select(undefined)
    else if (selected?.from && !ids.has(selected.from.i)) select({ i: selected.i, j: selected.j })
    if (anchor.current !== undefined && !ids.has(anchor.current)) anchor.current = undefined
    if (marked.size && [...marked].some((i) => !ids.has(i)))
      mark(new Set([...marked].filter((i) => ids.has(i))))
  }, [rows, local.active])
  useEffect(() => {
    if (!viewWidth || !jump) return
    setJump(undefined)
    const k = visible.findIndex((f) => f.i === jump.column)
    if (k < 0) return
    const row = active ?? rows.find((r) => r.index === jump.row) ?? rows[virtual.range?.startIndex ?? 0]
    select({ i: row?.index, j: jump.column })
    if (jump.column !== pinned)
      horizontal.scrollToIndex(k, { align: pinned === undefined ? 'center' : 'start' })
    if (row) virtual.scrollToIndex(rows.indexOf(row), { align: 'auto' })
    scroll.current?.focus({ preventScroll: true })
  }, [viewWidth, jump, visible, pinned, active, rows, virtual, horizontal])
  const changed = Object.keys(tab?.edits ?? {}).length
  const group = useMemo(() => rows.filter((row) => marked.has(row.index)), [rows, marked])
  const range = useMemo(() => cellRange(rows, visible, selected), [rows, visible, selected])
  const activeField = selected && visible.find((f) => f.i === selected.j)
  const block = useMemo(() => {
    if (range) return range
    if (group.length) return { rows: group, fields: visible }
    if (active && activeField) return { rows: [active], fields: [activeField] }
  }, [range, group, visible, active, activeField])
  const scope = useSelectionStats(block, p.engine, inspector === 'aggregate')
  const { stats } = scope
  const cellDrag = useCellDrag({
    scroll,
    rows,
    visible,
    pinned,
    line,
    select,
    start: () => {
      mark(new Set())
      anchor.current = undefined
    },
  })
  const find = useGridFind(
    { rows, fields: visible },
    reveal,
    () => scroll.current?.focus({ preventScroll: true }),
    range || group.length ? block : undefined,
  )
  function reveal(row: Row, j: number, focus = true) {
    mark(new Set())
    anchor.current = row.index
    select({ i: row.index, j })
    if (focus) scroll.current?.focus({ preventScroll: true })
    virtual.scrollToIndex(rows.indexOf(row), { align: 'auto' })
    if (j !== pinned)
      horizontal.scrollToIndex(
        visible.findIndex((f) => f.i === j),
        { align: 'auto' },
      )
  }
  function openInspector(mode?: InspectorMode) {
    if (mode && !active && rows.length && visible.length)
      reveal(rows[virtual.range?.startIndex ?? 0] ?? rows[0], activeField?.i ?? visible[0].i)
    inspect(mode)
    scroll.current?.focus({ preventScroll: true })
  }
  // Opening the inspector can narrow the viewport enough to cover the active cell.
  useEffect(() => {
    if (!inspector || !viewWidth || !activeField || activeField.i === pinned) return
    horizontal.scrollToIndex(visible.indexOf(activeField), { align: 'auto' })
  }, [inspector, viewWidth])
  function copyStats() {
    if (stats) void copyText(statsTsv(stats))
    else toast(tr('正在统计…'), 'info')
  }
  const hasGroup = group.length > 0
  const all = hasGroup && group.length === rows.length
  const canFill =
    editable &&
    hasGroup &&
    !!table?.columns.some(bulkColumn) &&
    group.every((r) => r.change?.action !== 'delete')
  const canRemove =
    !range &&
    !busy &&
    (hasGroup ? group.every((row) => editable || row.index < 0) : !!active && (editable || active.index < 0))
  function selectAll() {
    if (!rows.length) return
    mark(new Set(rows.map((r) => r.index)))
    anchor.current = rows[0].index
    select({ i: rows[0].index, j: visible[0].i })
    scroll.current?.focus({ preventScroll: true })
  }
  function clear() {
    mark(new Set())
    anchor.current = undefined
    select(undefined)
  }
  function choose(
    row: Row,
    j: number,
    e: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>,
    gutter = false,
  ) {
    const multi = e.ctrlKey || e.metaKey
    const i = row.index
    if (e.shiftKey && !multi && !gutter && !hasGroup && active && selected) {
      select({ i, j, from: selected.from ?? { i: active.index, j: selected.j } })
      scroll.current?.focus({ preventScroll: true })
      return
    }
    if (e.shiftKey && (gutter || hasGroup || multi)) {
      const range = rowRange(
        rows.map((r) => r.index),
        anchor.current ?? selected?.i,
        i,
      )
      mark(new Set(multi ? [...marked, ...range] : range))
    } else if (multi || gutter) {
      const next = new Set(marked)
      if (multi && !group.length && active && active.index !== i) next.add(active.index)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      mark(next)
      anchor.current = i
      if (!next.has(i)) {
        const first = rows.find((r) => next.has(r.index))
        select(first ? { i: first.index, j } : undefined)
        scroll.current?.focus({ preventScroll: true })
        return
      }
    } else {
      mark(new Set())
      anchor.current = i
    }
    select({ i, j })
    scroll.current?.focus({ preventScroll: true })
  }
  function multiCopy(items: Row[]) {
    return copyText(blockTsv({ rows: items, fields: visible }))
  }
  function removeGroup() {
    if (!tab || !canRemove) return
    if (!group.length) {
      if (active) remove(active)
      return
    }
    stageMany(tab, (edits) =>
      removeRows(
        grid.rows,
        edits,
        group.map((r) => r.index),
      ),
    )
    clear()
  }
  const refresh = (opts: Partial<Browse> = {}) => {
    if (tab) void loadTable(tab, opts)
    else if ('sql' in grid && typeof grid.sql === 'string') {
      const stmts = splitSql(grid.sql, p.engine)
      if (stmts.length !== 1 || !isRead(stmts[0]) || stmts[0].words[0] === 'WITH')
        return toast(tr('请在编辑器中确认后重新执行此语句'), 'info')
      void runQuery('current', false, grid.sql)
    }
  }
  const go = (target: number, n = limit) => {
    if (tab) refresh({ offset: target, size: n })
    else {
      setOff(target)
      setSize(n)
    }
  }
  const commitSearch = (term: string) => {
    if (tab) refresh({ search: term, offset: 0 })
    else {
      setSearch(term)
      setOff(0)
    }
  }
  const rules = (items: Rule[]) => {
    show(undefined)
    if (tab) refresh({ filters: items, offset: 0 })
    else {
      setConditions(items)
      setOff(0)
    }
  }
  const applySort = (next: SortKey[]) => {
    if (next.length > MAX_SORT_COLUMNS) return toast(tr('最多按 {0} 列排序。', MAX_SORT_COLUMNS), 'info')
    show(undefined)
    if (tab) {
      const keys = next.map(({ index, desc }) => ({ column: fields[index].name, desc }))
      refresh({ sort: keys.length > 1 ? keys : keys[0], offset: 0 })
    } else {
      setLocalSort(next)
      setOff(0)
    }
  }
  const canEdit = (r: Row, c: Column) =>
    !busy &&
    !!c &&
    !c.generated &&
    !isBinary(c.type) &&
    r.change?.action !== 'delete' &&
    (r.index < 0 || editable)
  function update(r: Row, j: number, value: Cell) {
    if (!tab || !table || !canEdit(r, table.columns[j])) return false
    const c = table.columns[j],
      old = grid.rows[r.index]
    const current = r.cells[j]
    if (
      !isDefault(r, c) &&
      (current === value || (current !== null && value !== null && String(current) === String(value)))
    )
      return true
    const values = { ...r.change?.values, [c.name]: value }
    if (old && (old[j] === value || (old[j] !== null && value !== null && String(old[j]) === String(value))))
      delete values[c.name]
    return stage(
      tab,
      r.index,
      !old
        ? { action: 'insert', values }
        : Object.keys(values).length
          ? { action: 'update', original: old, values }
          : undefined,
    )
  }
  function startEdit(row: Row, j: number) {
    if (tab && table && canEdit(row, table.columns[j])) {
      const value = String(row.cells[j] ?? '')
      if (value.length > 200 || /[\r\n]/.test(value) || /^\s*[[{]/.test(value)) {
        select({ i: row.index, j })
        show('value')
      } else edit({ i: row.index, j, value })
    } else openModal({ kind: 'value', title: fields[j].name, value: row.cells[j] })
  }
  const finishEdit = (row: Row, j: number) => {
    if (!editing || !table) return
    try {
      const old = row.cells[j]
      if (!(old === null && editing.value === ''))
        update(row, j, asCell(table.columns[j], editing.value, p.engine))
      edit(undefined)
    } catch (e) {
      report(e)
      edit(undefined)
    }
  }
  function remove(row: Row) {
    if (!tab) return
    if (busy || (!editable && row.index >= 0)) return
    if (row.index < 0 || row.change?.action === 'delete') stage(tab, row.index)
    else stage(tab, row.index, { action: 'delete', original: grid.rows[row.index], values: {} })
    select(undefined)
  }
  function locate({ row, field }: Address) {
    view(undefined)
    clear()
    setJump({ column: field.i, row: row.index })
  }
  function compare(selection = !!range || hasGroup, row = active, j = selected?.j) {
    const page = { rows, fields: visible }
    const field = visible.find((f) => f.i === j)
    const pair = pairFor(
      page,
      row && field ? { row, field } : undefined,
      selection ? range : undefined,
      selection ? group : undefined,
    )
    if (pair) view({ page, pair })
  }
  function cloneAction(selection = !!range || hasGroup, row = active): NonNullable<MenuEntry> {
    const sources = selection ? (range?.rows ?? group) : row ? [row] : []
    const disabled =
      !writable || busy || !sources.length || sources.some((r) => r.change?.action === 'delete')
    return {
      text: tr('克隆行'),
      icon: CopyPlus,
      key: shortcut('Ctrl D'),
      disabled,
      run: () => {
        if (!disabled) clone(sources)
      },
    }
  }
  function gridTools(selection = !!range || hasGroup, row = active, j = selected?.j): MenuEntry[] {
    return [
      {
        text: tr('在当前页查找'),
        key: shortcut('Ctrl F'),
        icon: ScanSearch,
        run: () => find.open(selection ? block : undefined),
      },
      {
        text: tr('比较单元格'),
        key: shortcut('Ctrl Shift D'),
        icon: Diff,
        disabled: rows.length * visible.length < 2,
        run: () => compare(selection, row, j),
      },
      {
        text: tr('转置查看'),
        icon: TableProperties,
        disabled: !rows.length,
        run: () => view({ page: { rows, fields: visible }, selection: selection ? block : undefined }),
      },
      ...(j !== undefined ? [local.action(j)] : []),
      ...(tab && writable ? [cloneAction(selection, row)] : []),
    ]
  }
  function rangeMenu(): MenuEntry[] {
    if (!range) return []
    return [
      { text: tr('复制选区'), key: shortcut('Ctrl C'), icon: Copy, run: () => copyText(blockTsv(range)) },
      { text: tr('复制选区（含列名）'), icon: TableProperties, run: () => copyText(blockTsv(range, true)) },
      { text: tr('复制为 JSON'), icon: Braces, run: () => copyText(blockJson(range)) },
      null,
      ...gridTools(),
      { text: tr('显示聚合视图'), icon: Sigma, run: () => openInspector('aggregate') },
      {
        text: tr('复制聚合结果'),
        key: shortcut('Ctrl Shift C'),
        icon: Copy,
        disabled: !stats,
        run: copyStats,
      },
    ]
  }
  function copyMenu(r?: Row): MenuEntry[] {
    const items = hasGroup && (!r || marked.has(r.index)) ? group : r ? [r] : rows
    const cells = items.map((row) => row.cells)
    const names = uniqueNames(fields)
    return [
      {
        text:
          items === group ? tr('复制已选 ') + rowCount(group.length) : r ? tr('复制整行') : tr('复制当前页'),
        icon: Copy,
        run: () => multiCopy(items),
      },
      {
        text: tr('复制为 JSON'),
        icon: Braces,
        run: () =>
          copyText(
            JSON.stringify(
              cells.map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]]))),
              null,
              2,
            ),
          ),
      },
      {
        text: tr('复制为 INSERT'),
        disabled: fields.some((f) => f.binary || isBinary(f.type)),
        icon: TextCursorInput,
        run: () => copyText(insertScript(p.engine, name, names, cells, schema)),
      },
    ]
  }
  function changeVisibility(next: Set<number>, target?: number) {
    if (selected?.from) select({ i: selected.i, j: selected.j })
    hide(next)
    if (target !== undefined) setJump({ column: target })
    else if (selected && next.has(selected.j)) select(undefined)
  }
  function definition(j: number, row = active?.index): MenuEntry {
    const { name, origin } = fields[j]
    if (tab)
      return {
        text: tr('在结构中定位 · {0}', name),
        icon: Columns3,
        key: 'F12',
        run: () => patchTab(tab.id, { section: 'columns', columnFocus: { name, row }, error: undefined }),
      }
    if (
      !('sql' in grid) ||
      !origin ||
      !tableBy(profile, origin.table)?.columns.some((c) => c.name === origin.column)
    )
      return null
    return {
      text: tr('查看源表结构 · ') + origin.table,
      icon: Columns3,
      key: 'F12',
      run: () => openTable(profile, origin.table, 'columns', undefined, origin.column),
    }
  }
  function headerMenu(e: MouseEvent, j: number) {
    const source = definition(j)
    const fixed = pinned === j
    context(e, [
      {
        text: tr('在此列查找'),
        icon: ScanSearch,
        run: () => find.open(undefined, j),
      },
      local.action(j),
      {
        text: tr('选中本页此列'),
        icon: TableProperties,
        disabled: !rows.length,
        run: () => {
          const first = rows[0]
          if (!first) return
          mark(new Set())
          anchor.current = first.index
          select({ i: rows.at(-1)!.index, j, from: { i: first.index, j }, wholeColumn: true })
          scroll.current?.focus({ preventScroll: true })
        },
      },
      { text: tr('多列排序'), icon: ArrowUpDown, run: () => show('sort') },
      { text: tr('定位与显示列'), icon: Search, key: shortcut('Ctrl G'), run: () => show('columns') },
      {
        text: fixed ? tr('取消固定') : tr('固定到左侧'),
        icon: fixed ? PinOff : Pin,
        run: () => {
          if (selected?.from) select({ i: selected.i, j: selected.j })
          pin(j)
          if (fixed) setJump({ column: j })
        },
      },
      {
        text: tr('隐藏此列'),
        icon: EyeOff,
        disabled: visible.length === 1,
        run: () => changeVisibility(new Set(hidden).add(j)),
      },
      {
        text: tr('隐藏其他列'),
        icon: EyeOff,
        disabled: visible.length === 1,
        run: () => changeVisibility(new Set(fields.map((_, i) => i).filter((i) => i !== j)), j),
      },
      {
        text: tr('重置列布局'),
        icon: RotateCcw,
        run: () => {
          if (selected?.from) select({ i: selected.i, j: selected.j })
          reset()
        },
      },
      null,
      { text: tr('复制列名'), icon: Copy, run: () => copyText(fields[j].name) },
      ...(source ? [source] : []),
    ])
  }
  function cellMenu(e: MouseEvent, r: Row, j: number) {
    if (
      range?.contains(
        rows.indexOf(r),
        visible.findIndex((f) => f.i === j),
      )
    ) {
      context(e, rangeMenu())
      return
    }
    if (!marked.has(r.index)) {
      mark(new Set())
      anchor.current = r.index
    }
    select({ i: r.index, j })
    if (marked.has(r.index) && group.length > 1) {
      const items: MenuEntry[] = [...copyMenu(r), null, ...gridTools(true, r, j)]
      if (tab) {
        items.push(
          null,
          { text: tr('批量修改…'), icon: PencilLine, disabled: !canFill || busy, run: () => show('batch') },
          {
            text: tr('暂存删除 ') + rowCount(group.length),
            icon: Trash2,
            danger: true,
            disabled: !canRemove,
            run: removeGroup,
          },
        )
      }
      context(e, items)
      return
    }
    const f = fields[j],
      v = r.cells[j]
    const entries: MenuEntry[] = [
      { text: tr('复制单元格'), key: shortcut('Ctrl C'), icon: Copy, run: () => copyText(valText(v)) },
      {
        text: tr('显示值编辑器'),
        key: shortcut('Shift Enter'),
        icon: PanelRight,
        run: () => {
          inspect('value')
          scroll.current?.focus({ preventScroll: true })
        },
      },
      {
        text: tr('查看完整值'),
        icon: Maximize2,
        run: () => openModal({ kind: 'value', title: f.name, value: v }),
      },
      {
        text: tr('筛选该值'),
        icon: Filter,
        run: () =>
          rules([
            ...filters,
            { column: filterFields[j].name, op: v === null ? 'isnull' : 'eq', value: valText(v) },
          ]),
      },
    ]
    entries.push(local.action(j, r), ...gridTools(false, r, j))
    const tables = get().catalogs[profile]?.tables ?? []
    const source = !tab && 'sql' in grid ? resultOrigin(tables, fields, r.cells, j) : undefined
    if (source) {
      const base = source.table.name
      entries.push(null)
      if (source.primary.length)
        entries.push({
          text: tr('按主键查看源记录 · ') + base,
          icon: KeyRound,
          run: () => openTable(profile, base, 'rows', { filters: source.primary }),
        })
      if (source.same.length && !(source.column.pk && source.primary.length === 1))
        entries.push({
          text: tr('查看同值记录 · ') + base + '.' + source.column.name,
          icon: Table2,
          run: () => openTable(profile, base, 'rows', { filters: source.same }),
        })
    }
    if (tab || source) entries.push(definition(j, r.index))
    const originTable = table ?? source?.table
    if (originTable && !unknownBinary && r.change?.action !== 'delete') {
      const links = rowLinks(tables, originTable, source?.column.name ?? f.name, source?.projected ?? r.cells)
      for (const link of links) {
        const label = (link.reverse ? tr('查看引用记录 · ') : tr('查看关联记录 · ')) + link.table
        const repeat = links.some(
          (other) => other !== link && link.reverse === other.reverse && link.table === other.table,
        )
        entries.push({
          text: repeat ? label + ' (' + link.filters.map((f) => f.column).join(', ') + ')' : label,
          icon: link.reverse ? ArrowRightLeft : Link2,
          run: () => openTable(profile, link.table, 'rows', { filters: link.filters }),
        })
      }
    }
    if (tab && table && canEdit(r, table.columns[j]))
      entries.push(
        null,
        { text: tr('编辑单元格'), icon: Edit3, run: () => startEdit(r, j) },
        {
          text: tr('设为 NULL'),
          icon: Eraser,
          disabled: !table.columns[j].nullable,
          run: () => update(r, j, null),
        },
        { text: tr('编辑整行'), run: () => show(r.index) },
        { text: tr('暂存删除'), danger: true, icon: Trash2, run: () => remove(r) },
      )
    if (tab && r.change) {
      const change = r.change
      if (table?.columns[j] && canDropField(change, table.columns[j]))
        entries.push({
          text: tr('撤销该字段的暂存'),
          icon: Undo2,
          disabled: busy,
          run: () => stage(tab, r.index, dropField(change, f.name)),
        })
      entries.push({
        text: tr('撤销该行更改'),
        icon: RotateCcw,
        disabled: busy,
        run: () => stage(tab, r.index),
      })
    }
    context(e, [...entries, null, ...copyMenu(r)])
  }
  function keyboard(e: KeyboardEvent) {
    if (editing || e.nativeEvent.isComposing || find.keyboard(e)) return
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'd') {
      e.preventDefault()
      if (e.shiftKey) compare()
      else cloneAction().run?.()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      show('columns')
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      selectAll()
      return
    }
    if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      openInspector('value')
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c' && block) {
      e.preventDefault()
      copyStats()
      return
    }
    if (e.key === 'Escape') {
      if (e.shiftKey && inspector) {
        e.preventDefault()
        openInspector()
        return
      }
      clear()
      return
    }
    if (range) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        void copyText(blockTsv(range))
        return
      }
      if (['Delete', 'Backspace', 'Enter', 'F2'].includes(e.key)) {
        e.preventDefault()
        return
      }
    }
    if (hasGroup) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        void multiCopy(group)
        return
      }
      if (e.key === 'Delete' && tab) {
        e.preventDefault()
        removeGroup()
        return
      }
      if (group.length > 1 && ['Enter', 'F2'].includes(e.key) && canFill) {
        e.preventDefault()
        show('batch')
        return
      }
    }
    if (selected && e.key === 'F12') {
      e.preventDefault()
      definition(selected.j)?.run?.()
      return
    }
    if (!selected || !active) return
    const { j } = selected
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      void copyText(valText(active.cells[j]))
      return
    }
    if (['Enter', 'F2'].includes(e.key)) {
      e.preventDefault()
      startEdit(active, j)
      return
    }
    if (e.key === 'Delete' && table?.columns[j].nullable) {
      update(active, j, null)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    let i = rows.indexOf(active)
    let k = visible.findIndex((f) => f.i === j)
    if (e.key === 'Home' || e.key === 'End') {
      k = e.key === 'Home' ? 0 : visible.length - 1
      if (e.ctrlKey || e.metaKey) i = e.key === 'Home' ? 0 : rows.length - 1
    } else {
      i += e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      k += e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    }
    const next = visible[k]
    if (rows[i] && next) {
      choose(
        rows[i],
        next.i,
        e.key === 'Home' || e.key === 'End' ? { shiftKey: e.shiftKey, ctrlKey: false, metaKey: false } : e,
      )
      virtual.scrollToIndex(i, { align: 'auto' })
      if (next.i !== pinned || e.key === 'Home') horizontal.scrollToIndex(k, { align: 'auto' })
    }
  }
  const page = Math.floor(offset / limit) + 1,
    pages = Math.max(1, Math.ceil(count / limit))
  return (
    <div className="data-grid">
      <div className="grid-actions">
        <div className="input-icon grid-search">
          <Search size={14} />
          <input
            aria-label={tr('搜索数据')}
            placeholder={
              viewWidth < 820
                ? tab && language() !== 'en'
                  ? tr('搜索全表')
                  : tr('搜索')
                : tab
                  ? tr('搜索全表，回车应用')
                  : tr('搜索结果…')
            }
            title={tab ? tr('搜索全表，回车应用') : tr('搜索结果…')}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              if (!tab) commitSearch(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitSearch(draft)
            }}
          />
          {draft && (
            <button
              title={tr('清空搜索')}
              onClick={() => {
                setDraft('')
                commitSearch('')
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
        <IconButton
          small
          icon={Grid2X2Plus}
          title={tr('表格工具')}
          aria-haspopup="menu"
          tone={find.showing ? 'soft' : 'ghost'}
          onClick={(e) => popup(e.currentTarget, gridTools())}
        />
        <Button
          tone={filters.length ? 'soft' : 'ghost'}
          small
          icon={ListFilter}
          onClick={() => show('filters')}
        >
          {tr('筛选')}
          {filters.length ? ' ' + filters.length : ''}
        </Button>
        <Button
          small
          tone={hidden.size ? 'soft' : 'ghost'}
          title={tr('定位与显示列') + '  ' + shortcut('Ctrl+G')}
          aria-haspopup="dialog"
          aria-keyshortcuts="Control+g Meta+g"
          icon={Columns3}
          onClick={() => show('columns')}
        >
          {tr(language() === 'en' ? '列选择' : '列')}
          {hidden.size > 0 && ' ' + visible.length + '/' + fields.length}
        </Button>
        <Button
          small
          tone={sorts.length ? 'soft' : 'ghost'}
          icon={ArrowUpDown}
          title={tr('多列排序')}
          aria-label={tr('多列排序')}
          aria-haspopup="dialog"
          onClick={() => show('sort')}
          disabled={!fields.length}
        >
          {sorts.length ? sorts.length : undefined}
        </Button>
        {tab && (
          <>
            <span className="sep" />
            <IconButton
              small
              icon={Plus}
              title={tr('新增行')}
              disabled={!writable || busy}
              onClick={() => show(Math.min(0, ...Object.keys(tab.edits).map(Number)) - 1)}
            />
            <IconButton
              small
              icon={Minus}
              title={tr('暂存删除所选行')}
              disabled={!canRemove}
              onClick={removeGroup}
            />
            <IconButton
              small
              icon={group.length > 1 ? PencilLine : Edit3}
              title={group.length > 1 ? tr('批量修改所选行') : tr('编辑整行')}
              disabled={
                busy ||
                (group.length > 1
                  ? !canFill
                  : !!range ||
                    !active ||
                    (!editable && active.index >= 0) ||
                    active.change?.action === 'delete')
              }
              onClick={() => (group.length > 1 ? show('batch') : active && show(active.index))}
            />
            {writable && (
              <IconButton
                small
                title={tr('粘贴表格数据  Ctrl+V')}
                icon={ClipboardPaste}
                disabled={busy}
                onClick={() => paste('')}
              />
            )}
            {(!!tab.undo?.length || !!tab.redo?.length) && (
              <>
                <IconButton
                  small
                  icon={Undo2}
                  title={tr('撤销上一步  Ctrl+Z')}
                  disabled={busy || !tab.undo?.length}
                  onClick={() => undoGrid(tab, 'undo')}
                />
                <IconButton
                  small
                  icon={Redo2}
                  title={tr('重做  Ctrl+Y')}
                  disabled={busy || !tab.redo?.length}
                  onClick={() => undoGrid(tab, 'redo')}
                />
              </>
            )}
            {changed > 0 && (
              <>
                <Button tone="primary" icon={Check} small disabled={busy} onClick={() => show('commit')}>
                  {tr('提交 ')}
                  {changed}
                </Button>
                <IconButton
                  icon={RotateCcw}
                  title={tr('撤销全部未提交修改')}
                  small
                  disabled={busy}
                  onClick={() => stageMany(tab, () => ({}))}
                />
              </>
            )}
          </>
        )}
        <span className="grow" />
        {drill && (
          <Button
            small
            tone="soft"
            icon={Table2}
            disabled={!active}
            title={tr('选中一个分组后查看其原始行')}
            onClick={() => active && drill(active.cells)}
          >
            {tr('查看明细')}
          </Button>
        )}
        {(tab || 'sql' in grid) && (
          <IconButton
            small
            icon={RefreshCw}
            title={tab ? tr('刷新数据') : tr('重新执行此结果的查询')}
            disabled={busy}
            onClick={() => refresh()}
          />
        )}
        <IconButton
          small
          icon={PanelRight}
          title={tr('显示值编辑器') + '  ' + shortcut('Shift+Enter')}
          aria-expanded={!!inspector}
          aria-keyshortcuts="Shift+Enter"
          tone={inspector ? 'soft' : 'ghost'}
          onClick={() => openInspector(inspector ? undefined : 'value')}
        />
        <IconButton
          small
          icon={Copy}
          title={tr('复制数据')}
          onClick={(e) => popup(e.currentTarget, range ? rangeMenu() : copyMenu(active), 'right')}
          disabled={!rows.length}
        />
        {tab && (
          <IconButton
            small
            title={tr('跨库传输当前表')}
            icon={ArrowRightLeft}
            disabled={busy || !!changed || !count || local.active}
            onClick={() => openModal({ kind: 'transfer', profile, table: tab.table, sourceView: tab.browse })}
          />
        )}
        {tab && writable && (
          <Button
            small
            tone="ghost"
            icon={Upload}
            disabled={busy || !!changed}
            onClick={() => openModal({ kind: 'import', profile, table: tab.table })}
          >
            {tr('导入')}
          </Button>
        )}
        <Button
          small
          tone="ghost"
          icon={Download}
          disabled={!count || !!changed || !rows.length}
          onClick={() =>
            openModal({
              kind: 'export',
              profile,
              name,
              schema,
              source: hasGroup || range || local.active ? undefined : tab?.browse,
              fields: range?.fields ?? fields,
              rows: range
                ? range.rows.map((r) => range.fields.map((f) => r.cells[f.i]))
                : hasGroup
                  ? group.map((r) => r.cells)
                  : local.active
                    ? rows.map((r) => r.cells)
                    : filtered,
              count: range?.rows.length ?? (hasGroup ? group.length : local.active ? rows.length : count),
              selection: !!range || hasGroup || local.active,
            })
          }
        >
          {range ? tr('导出选区') : local.active && !hasGroup ? tr('导出本页') : tr('导出')}
        </Button>
      </div>
      {!!filters.length && (
        <div className="applied-filters">
          {filters.map((f, i) => (
            <button key={i} onClick={() => rules(filters.filter((_, j) => j !== i))}>
              {f.column} {operators[f.op]} {f.op.endsWith('null') ? '' : f.value}
              <X size={12} />
            </button>
          ))}
          <button onClick={() => rules([])}>{tr('清除全部')}</button>
        </div>
      )}
      {local.strip}
      {find.content}
      <div className="grid-workspace">
        <div
          className="grid-scroll"
          role="grid"
          aria-multiselectable="true"
          aria-colcount={visible.length + 1}
          aria-rowcount={rows.length + 1}
          aria-label={name}
          ref={scroll}
          tabIndex={0}
          onPaste={(e) => {
            if (editing || !(tab && writable) || busy) return
            const text = e.clipboardData.getData('text/plain')
            if (!text) return
            e.preventDefault()
            paste(text)
          }}
          onKeyDown={keyboard}
          style={vars({ '--g-gutter': gutter + 'px', '--g-header': header + 'px', '--g-row': line + 'px' })}
        >
          <div className="grid-inner" style={{ width: horizontal.getTotalSize() }}>
            <div className="grid-head" role="row" aria-rowindex={1}>
              <button
                type="button"
                className={cx('row-number', hasGroup && 'marked')}
                title={all ? tr('清除选择') : tr('选择当前页  Ctrl+A')}
                disabled={!rows.length}
                onClick={() => (all ? clear() : selectAll())}
              >
                {all ? <SquareCheck size={15} /> : hasGroup ? <SquareMinus size={15} /> : <Hash size={13} />}
              </button>
              {rendered.map(({ field: f, index, style }) => {
                const rank = sorts.findIndex((s) => s.index === f.i)
                const sort = sorts[rank]
                return (
                  <div
                    className={cx(
                      'heading',
                      pinned === f.i && 'frozen',
                      sort && 'sorted',
                      selected?.j === f.i && 'current-column',
                    )}
                    key={f.i}
                    role="columnheader"
                    style={style}
                    aria-colindex={index + 2}
                    data-field-index={f.i}
                    aria-sort={sort ? (sort.desc ? 'descending' : 'ascending') : undefined}
                    aria-description={sort && sorts.length > 1 ? tr('排序优先级 {0}', rank + 1) : undefined}
                    title={
                      filterFields[f.i].name +
                      ' · ' +
                      f.type +
                      (f.origin ? tr(' · 来源 ') + f.origin.table + '.' + f.origin.column : '') +
                      '\n' +
                      tr('按住 Shift 点击列头可追加排序，再次点击切换降序，第三次移除该列。')
                    }
                    onClick={(e) => applySort(cycleSort(sorts, f.i, e.shiftKey))}
                    onContextMenu={(e) => headerMenu(e, f.i)}
                  >
                    {pinned === f.i ? <Pin size={14} className="accent" /> : <TypeIcon f={f} />}
                    <span className="truncate">{f.name}</span>
                    {!binaryField(f) && pageRows.length > 0 && (
                      <button
                        type="button"
                        className={cx('page-filter-toggle', local.rules.has(f.i) && 'applied')}
                        title={tr('本页按值筛选') + ' · ' + filterFields[f.i].name}
                        onClick={(e) => {
                          e.stopPropagation()
                          local.open(f.i)
                        }}
                      >
                        <Filter size={13} />
                      </button>
                    )}
                    {sort ? (
                      <span className="sort-indicator" aria-hidden="true">
                        {sort.desc ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
                        {sorts.length > 1 && <sup>{rank + 1}</sup>}
                      </span>
                    ) : (
                      <ArrowUpDown size={12} className="sort-icon" />
                    )}
                    <i
                      className="resize-col"
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => {
                        const start = f.width
                        let next = start
                        drag(
                          e,
                          (dx) => {
                            next = Math.max(55, Math.min(800, start + dx))
                            resize(f.i, next, true)
                          },
                          () => {
                            if (next !== start) resize(f.i, next)
                          },
                        )
                      }}
                      onDoubleClick={() =>
                        resize(
                          f.i,
                          Math.min(
                            500,
                            Math.max(
                              widthFor(f),
                              ...rows
                                .slice(0, 120)
                                .map(
                                  (r) => valText(r.cells[f.i]).replace(/[^\x00-\xff]/g, 'aa').length * 8 + 24,
                                ),
                            ),
                          ),
                        )
                      }
                    />
                  </div>
                )
              })}
            </div>
            <div className="grid-body" style={{ height: virtual.getTotalSize() }}>
              {virtual.getVirtualItems().map((v) => {
                const r = rows[v.index]
                if (!r) return null
                return (
                  <div
                    role="row"
                    key={v.key}
                    aria-rowindex={v.index + 2}
                    aria-selected={marked.has(r.index)}
                    className={cx(
                      'grid-row',
                      r.change?.action,
                      (marked.has(r.index) || selected?.i === r.index) && 'row-selected',
                    )}
                    style={{ transform: 'translateY(' + v.start + 'px)' }}
                  >
                    <button
                      type="button"
                      tabIndex={-1}
                      className={cx('row-number', marked.has(r.index) && 'marked')}
                      onClick={(e) => choose(r, visible[0]?.i || 0, e, true)}
                      aria-pressed={marked.has(r.index)}
                      aria-label={
                        r.index < 0 ? tr('选择新增行 ') + -r.index : tr('选择第 {0} 行', r.index + 1 + offset)
                      }
                      title={tr('点击多选，Shift 连续选择')}
                    >
                      {marked.has(r.index) ? (
                        <SquareCheck size={15} />
                      ) : r.index < 0 ? (
                        '+'
                      ) : (
                        r.index + 1 + offset
                      )}
                    </button>
                    {rendered.map(({ field: f, index, style }) => {
                      const j = f.i,
                        value = r.cells[j]
                      const sel = selected?.i === r.index && selected.j === j
                      const inside = range?.contains(v.index, index) ? range : undefined
                      const isEditing = editing?.i === r.index && editing.j === j
                      const modified = r.change && Object.hasOwn(r.change.values, f.name)
                      return (
                        <div
                          role="gridcell"
                          key={j}
                          style={style}
                          aria-colindex={index + 2}
                          data-field-index={j}
                          aria-selected={sel || !!inside}
                          title={valText(value).slice(0, 600)}
                          className={cx(
                            'cell',
                            pinned === j && 'frozen',
                            cellTone?.(r.cells, j),
                            sel && 'selected',
                            !isEditing && find.highlight(v.index, index),
                            inside && 'in-range',
                            inside && v.index === inside.top && 'edge-top',
                            inside && v.index === inside.bottom && 'edge-bottom',
                            inside && index === inside.left && 'edge-left',
                            inside && index === inside.right && 'edge-right',
                            isNumeric(f.type) && 'num',
                            modified && 'modified',
                            isEditing && 'editing',
                          )}
                          onPointerDown={(e) => {
                            if (!isEditing) cellDrag.begin(e, { i: r.index, j })
                          }}
                          onClick={(e) => {
                            if (!isEditing && (!cellDrag.dragged.current || !e.detail)) choose(r, j, e)
                          }}
                          onContextMenu={(e) => cellMenu(e, r, j)}
                          onDoubleClick={(e) => {
                            if (e.shiftKey || e.metaKey || e.ctrlKey || isEditing || cellDrag.dragged.current)
                              return
                            if (drill) drill(r.cells)
                            else startEdit(r, j)
                          }}
                        >
                          {isEditing ? (
                            <input
                              autoFocus
                              onFocus={(e) => e.target.select()}
                              value={editing.value}
                              onBlur={() => finishEdit(r, j)}
                              onChange={(e) => edit({ ...editing, value: e.target.value })}
                              onKeyDown={(e) => {
                                e.stopPropagation()
                                if (e.nativeEvent.isComposing) return
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  finishEdit(r, j)
                                }
                                if (e.key === 'Escape') {
                                  e.preventDefault()
                                  edit(undefined)
                                }
                              }}
                            />
                          ) : (
                            <span className="truncate">
                              <Display value={value} field={f} added={r.index < 0 && !modified} />
                            </span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          </div>
          {!rows.length && (
            <div className="empty-grid">
              <Empty
                title={
                  local.active || filters.length || search || tab?.browse.search
                    ? tr('没有匹配的记录')
                    : tr('暂无数据')
                }
                icon={Table2}
              />
            </div>
          )}
        </div>
        {inspector && (
          <GridInspector
            mode={inspector}
            show={openInspector}
            fields={visible}
            rows={rows}
            field={activeField}
            row={active}
            offset={offset}
            select={reveal}
            block={block}
            scope={scope}
            edit={
              active &&
              activeField &&
              table &&
              !range &&
              !hasGroup &&
              canEdit(active, table.columns[activeField.i])
                ? () => show('value')
                : undefined
            }
          />
        )}
      </div>
      <div className="pagination">
        <span>
          {count ? `${offset + 1} – ${Math.min(offset + limit, count)}` : '0'}
          <span className="muted">
            {count === 1 ? tr('　共 1 行') : tr('　共 {0} 行', count.toLocaleString())}
          </span>
        </span>
        {grid.more && <span className="warning">{tr('已到结果上限')}</span>}
        {tab && !editable && (
          <span className="muted">
            {unknownBinary
              ? tr('检测到二进制值，本页只读')
              : p.readOnly
                ? tr('只读连接')
                : table?.kind === 'view'
                  ? tr('只读视图')
                  : table?.transactional === false
                    ? tr('表引擎不支持事务')
                    : tr('无可编辑主键')}
          </span>
        )}
        {hasGroup && (
          <div className="marked-tools">
            <strong>
              {tr('已选 ')}
              {rowCount(group.length)}
            </strong>
            {canFill && (
              <Button small tone="ghost" icon={PencilLine} disabled={busy} onClick={() => show('batch')}>
                {tr('批量修改')}
              </Button>
            )}
            <IconButton small icon={X} title={tr('清除选中  Esc')} onClick={clear} />
          </div>
        )}
        {range && <SelectionSummary block={range} scope={scope} open={() => openInspector('aggregate')} />}
        {tab && editable && !changed && !hasGroup && !range && (
          <span className="grid-hint muted">{tr('拖选统计 · 双击编辑 · 点击行号多选')}</span>
        )}
        <span className="grow" />
        <label className="select-small">
          <select
            value={limit}
            aria-label={tr('每页行数')}
            disabled={busy}
            onChange={(e) => go(0, Number(e.target.value))}
          >
            {[25, 50, 100, 200, 500, 1000].map((n) => (
              <option key={n} value={n}>
                {n} {tr('行 / 页')}
              </option>
            ))}
          </select>
          <ChevronDown size={13} />
        </label>
        <IconButton
          icon={ChevronsLeft}
          title={tr('第一页')}
          small
          disabled={offset === 0 || busy}
          onClick={() => go(0)}
        />
        <IconButton
          icon={ChevronLeft}
          title={tr('上一页')}
          small
          disabled={offset === 0 || busy}
          onClick={() => go(Math.max(0, offset - limit))}
        />
        <span className="page-num">
          {page} <span className="muted">/ {pages}</span>
        </span>
        <IconButton
          icon={ChevronRight}
          title={tr('下一页')}
          small
          disabled={page >= pages || busy}
          onClick={() => go(offset + limit)}
        />
        <IconButton
          icon={ChevronsRight}
          title={tr('最后一页')}
          small
          disabled={page >= pages || busy}
          onClick={() => go((pages - 1) * limit)}
        />
      </div>
      {local.dialog}
      {clones && tab && table && writable && (
        <CloneRowsModal
          tab={tab}
          table={table}
          engine={p.engine}
          page={pageRows}
          hidden={hidden}
          sources={clones}
          close={(first) => {
            clone(undefined)
            if (first !== undefined) {
              local.reset()
              clear()
              setJump({
                column: visible.find((f) => !skipClone(table.columns[f.i]))?.i ?? visible[0].i,
                row: first,
              })
            }
          }}
        />
      )}
      {preview &&
        (preview.pair ? (
          <CompareCells
            page={preview.page}
            initial={preview.pair}
            offset={offset}
            close={() => view(undefined)}
            locate={locate}
          />
        ) : (
          <TransposeGrid
            page={preview.page}
            selection={preview.selection}
            offset={offset}
            close={() => view(undefined)}
            locate={locate}
            compare={(pair) => view({ ...preview, pair })}
          />
        ))}
      {modal === 'columns' && (
        <ColumnPicker
          fields={fields}
          hidden={hidden}
          current={selected?.j}
          close={() => show(undefined)}
          apply={(next, target) => {
            show(undefined)
            changeVisibility(next, target)
          }}
        />
      )}
      {modal === 'sort' && (
        <SortModal
          fields={filterFields}
          hidden={hidden}
          value={sorts}
          local={!tab}
          close={() => show(undefined)}
          submit={applySort}
        />
      )}
      {modal === 'filters' && (
        <FilterModal fields={filterFields} value={filters} close={() => show(undefined)} submit={rules} />
      )}
      {pasted !== undefined && tab && writable && table && (
        <PasteModal
          tab={tab}
          table={table}
          text={pasted}
          selected={range?.fields[0].i ?? (active ? selected?.j : undefined)}
          indices={
            !editable || !active
              ? []
              : (range?.rows ?? (hasGroup ? group : rows.slice(rows.indexOf(active)))).map((r) => r.index)
          }
          exact={!!range || hasGroup}
          selectedWidth={range?.fields.length}
          visible={visible.map((f) => f.i)}
          close={(insert) => {
            paste(undefined)
            if (insert) {
              local.reset()
              clear()
              requestAnimationFrame(() => virtual.scrollToIndex(0, { align: 'start' }))
            }
          }}
        />
      )}
      {modal === 'value' && table && active && activeField && (
        <GridValueModal
          column={table.columns[activeField.i]}
          value={active.cells[activeField.i]}
          missing={isDefault(active, activeField)}
          engine={p.engine}
          save={(value) => update(active, activeField.i, value)}
          close={() => show(undefined)}
        />
      )}
      {modal === 'batch' && tab && table && canFill && (
        <BatchUpdateModal
          tab={tab}
          table={table}
          ids={group.map((row) => row.index)}
          initial={selected?.j}
          close={() => {
            show(undefined)
            scroll.current?.focus({ preventScroll: true })
          }}
        />
      )}
      {modal === 'commit' && tab && table && (
        <CommitModal tab={tab} table={table} close={() => show(undefined)} />
      )}
      {typeof modal === 'number' && tab && table && (
        <RowModal
          index={modal}
          tab={tab}
          table={table}
          close={() => show(undefined)}
          inserted={() => {
            local.reset()
            clear()
            setJump({ column: visible[0].i, row: modal })
          }}
        />
      )}
    </div>
  )
}
