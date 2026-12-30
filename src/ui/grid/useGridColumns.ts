import { useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { Field } from '../../shared/model'
import {
  gutter,
  gridRange,
  restoreLayout,
  saveLayout,
  visibleColumns,
  type ColumnLayout,
} from './gridColumns'
import { patchTab, type TableTab } from '../state'

export function useGridColumns(
  scroll: RefObject<HTMLDivElement | null>,
  fields: Field[],
  tab?: TableTab,
  editing?: number,
) {
  const [viewWidth, setViewWidth] = useState(0)
  const [layout, setLayout] = useState(() => restoreLayout(fields, tab?.columnLayout, tab?.columnFocus?.name))
  const visible = useMemo(() => visibleColumns(fields, layout, viewWidth), [fields, layout, viewWidth])
  const editIndex = editing === undefined ? -1 : visible.findIndex((f) => f.i === editing)
  const pinned = layout.pinned
  const fixed = pinned !== undefined && visible[0]?.i === pinned
  const horizontal = useVirtualizer({
    horizontal: true,
    count: visible.length,
    getScrollElement: () => scroll.current,
    estimateSize: (i) => visible[i].width,
    paddingStart: gutter,
    scrollPaddingStart: gutter + (fixed ? visible[0].width : 0),
    overscan: 3,
    rangeExtractor: useMemo(() => gridRange(editIndex, fixed), [editIndex, fixed]),
  })
  useLayoutEffect(() => {
    const el = scroll.current!
    const resize = () => setViewWidth(el.clientWidth)
    const observer = new ResizeObserver(resize)
    resize()
    observer.observe(el)
    return () => observer.disconnect()
  }, [scroll])
  useLayoutEffect(() => {
    horizontal.measure()
  }, [horizontal, visible])

  function apply(next: ColumnLayout) {
    setLayout(next)
    if (tab) {
      const columnLayout = saveLayout(fields, next)
      patchTab(tab.id, {
        columnLayout,
        ...(tab.columnFocus && columnLayout.hidden.includes(tab.columnFocus.name)
          ? { columnFocus: undefined }
          : {}),
      })
    }
  }
  function resize(index: number, width: number, preview = false) {
    const next = { ...layout, widths: new Map(layout.widths).set(index, width) }
    if (preview) setLayout(next)
    else apply(next)
  }
  const rendered = horizontal.getVirtualItems().map(({ index, start }) => {
    const field = visible[index]
    return { field, index, style: { left: start, width: field.width } }
  })
  return {
    visible,
    rendered,
    viewWidth,
    horizontal,
    pinned,
    hidden: layout.hidden,
    hide: (hidden: Set<number>) =>
      apply({ ...layout, hidden, pinned: pinned !== undefined && hidden.has(pinned) ? undefined : pinned }),
    pin: (i: number) => apply({ ...layout, pinned: i === pinned ? undefined : i }),
    reset: () => apply(restoreLayout(fields)),
    resize,
  }
}
