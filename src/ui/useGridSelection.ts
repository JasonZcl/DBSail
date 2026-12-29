import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from 'react'
import type { Engine } from '../shared/model'
import { gutter, header } from './gridColumns'
import {
  summarizeBlock,
  type Block,
  type GridStats,
  type Point,
  type Selection,
  type GridRow,
} from './gridSelection'

export function useSelectionStats(block: Block | undefined, engine: Engine, show: boolean) {
  const [column, pick] = useState<number>()
  const field =
    show && block && block.fields.length > 1 ? block.fields.find((f) => f.i === column) : undefined
  useEffect(() => {
    if (!field && column !== undefined) pick(undefined)
  }, [column, field])
  const scope = useMemo(
    () => (block && field ? { rows: block.rows, fields: [field] } : block),
    [block, field],
  )
  const stats = useBlockStats(scope, engine)
  return { field, pick, stats }
}

function useBlockStats(block: Block | undefined, engine: Engine) {
  const [ready, setReady] = useState<{ block: Block; engine: Engine; stats: GridStats }>()
  const large = block && block.fields.length * block.rows.length > 1024
  const immediate = useMemo(() => {
    if (!block || large) return
    const stats = summarizeBlock(block, engine).next()
    if (stats.done) return stats.value
  }, [block, engine, large])
  useEffect(() => {
    if (!block || !large) {
      setReady(undefined)
      return
    }
    const work = summarizeBlock(block, engine)
    const run = () => {
      const end = performance.now() + 7
      do {
        const next = work.next()
        if (next.done) {
          setReady({ block, engine, stats: next.value })
          return
        }
      } while (performance.now() < end)
      timer = window.setTimeout(run, 0)
    }
    let timer = window.setTimeout(run, 45)
    return () => window.clearTimeout(timer)
  }, [block, engine, large])
  if (large && ready?.block === block && ready?.engine === engine) return ready.stats
  return immediate
}

type DragOptions = {
  scroll: RefObject<HTMLDivElement | null>
  rows: GridRow[]
  visible: { i: number; width: number }[]
  pinned?: number
  line: number
  select: (selection: Selection) => void
  start: () => void
}
export function useCellDrag({ scroll, rows, visible, pinned, line, select, start }: DragOptions) {
  const cancel = useRef<() => void>(undefined)
  const dragged = useRef(false)
  useLayoutEffect(() => () => cancel.current?.(), [rows, visible, pinned, line])

  function begin(e: PointerEvent, from: Point) {
    dragged.current = false
    const el = scroll.current
    if (
      !el ||
      e.button !== 0 ||
      e.pointerType === 'touch' ||
      e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    )
      return
    cancel.current?.()
    const controller = new AbortController()
    const { signal } = controller
    const { clientX, clientY, pointerId } = e
    const fixed = visible[0]?.i === pinned ? visible[0].width : 0
    let x = clientX,
      y = clientY,
      frame = 0
    let last: Point | undefined
    const finish = () => {
      controller.abort()
      cancelAnimationFrame(frame)
      cancel.current = undefined
    }
    cancel.current = finish
    const track = () => {
      frame = 0
      const rect = el.getBoundingClientRect()
      const w = el.clientWidth,
        h = el.clientHeight
      const dx = x - rect.left,
        dy = y - rect.top
      const left = gutter + fixed
      // Compute the hit from the scroll offsets. The next virtual cells may
      // not have mounted yet, especially while dragging beyond the viewport.
      const beforeX = el.scrollLeft,
        beforeY = el.scrollTop
      if (dx < gutter || dx > w - 10) el.scrollLeft += dx < gutter ? -28 : 28
      if (dy < header || dy > h - 10) el.scrollTop += dy < header ? -line : line
      let col = 0
      if (!fixed || dx >= left) {
        let pos = el.scrollLeft + Math.min(w - 1, Math.max(left, dx)) - gutter
        while (col < visible.length - 1 && pos >= visible[col].width) pos -= visible[col++].width
      }
      const offset = el.scrollTop + Math.max(0, Math.min(h - 1, dy) - header)
      const row = Math.min(rows.length - 1, Math.floor(offset / line))
      const i = rows[row].index,
        j = visible[col].i
      if (!last || last.i !== i || last.j !== j) {
        last = { i, j }
        select({ i, j, from })
      }
      if (beforeX !== el.scrollLeft || beforeY !== el.scrollTop) frame = requestAnimationFrame(track)
    }
    window.addEventListener(
      'pointermove',
      (p) => {
        if (p.pointerId !== pointerId) return
        if (!(p.buttons & 1)) return finish()
        x = p.clientX
        y = p.clientY
        if (!dragged.current) {
          if (Math.hypot(x - clientX, y - clientY) < 4) return
          dragged.current = true
          start()
          el.focus({ preventScroll: true })
        }
        if (!frame) frame = requestAnimationFrame(track)
      },
      { signal },
    )
    window.addEventListener(
      'pointerup',
      (p) => {
        if (p.pointerId !== pointerId) return
        if (dragged.current) {
          cancelAnimationFrame(frame)
          x = p.clientX
          y = p.clientY
          track()
        }
        finish()
      },
      { signal },
    )
    window.addEventListener('pointercancel', finish, { signal })
    window.addEventListener('blur', finish, { signal })
    window.addEventListener(
      'keydown',
      (p) => {
        if (p.key === 'Escape') finish()
      },
      { signal },
    )
  }
  return { begin, dragged }
}
