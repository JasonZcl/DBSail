import { defaultRangeExtractor, type Range } from '@tanstack/react-virtual'
import type { Column, Field } from '../../shared/model'
import { widthFor } from './gridLogic'

export const gutter = 48
export const header = 33

// Tables have unique column names. Result aliases can be duplicate or empty.
// Prefix *all* labels in an ambiguous result, so a real alias like "#2 · x"
// cannot collide with a generated one. These labels never go into SQL.
export function localFilterFields(fields: Field[]) {
  const names = new Set(fields.map((f) => f.name))
  if (names.size === fields.length && !names.has('')) return fields
  return fields.map((f, i) => ({ ...f, name: '#' + (i + 1) + ' · ' + f.name }))
}

// Preserve physical ordinals in filtered lists. The picker ranks name hits,
// while the structure view keeps the column order from the database.
export function matchingColumns(fields: Field[], input: string, rank = false) {
  const term = input.trim().toLowerCase()
  const ordinal = /^#[1-9]\d*$/.test(term) ? Number(term.slice(1)) - 1 : -1
  const groups: number[][] = [[], [], [], []]
  fields.forEach((field, i) => {
    const name = field.name.toLowerCase()
    if (rank && i === ordinal) groups[0].unshift(i)
    else if (!term || i === ordinal || name === term) groups[0].push(i)
    else if (name.startsWith(term)) groups[rank ? 1 : 0].push(i)
    else if (name.includes(term)) groups[rank ? 2 : 0].push(i)
    else if (
      field.type.toLowerCase().includes(term) ||
      (field as Column).comment?.toLowerCase().includes(term)
    )
      groups[rank ? 3 : 0].push(i)
  })
  return groups.flat()
}

export type ColumnLayout = { hidden: Set<number>; widths: Map<number, number>; pinned?: number }
export type TableLayout = { hidden: string[]; widths: Map<string, number>; pinned?: string }

// Remap by name after a schema refresh. Never hide a newly added column
// just because a different column used to occupy its position.
export function restoreLayout(fields: Field[], saved?: TableLayout, reveal?: string): ColumnLayout {
  const hidden = new Set<number>()
  const widths = new Map<number, number>()
  let pinned: number | undefined
  if (saved) {
    const names = new Set(saved.hidden)
    fields.forEach(({ name }, i) => {
      if (name !== reveal && names.has(name)) hidden.add(i)
      if (name === saved.pinned && !hidden.has(i)) pinned = i
      const width = saved.widths.get(name)
      if (width !== undefined) widths.set(i, width)
    })
    if (hidden.size === fields.length) hidden.clear()
  }
  return { hidden, widths, pinned }
}

export function saveLayout(fields: Field[], layout: ColumnLayout): TableLayout {
  return {
    hidden: Array.from(layout.hidden, (i) => fields[i].name),
    widths: new Map(Array.from(layout.widths, ([i, width]) => [fields[i].name, width])),
    pinned: layout.pinned === undefined ? undefined : fields[layout.pinned].name,
  }
}

export function visibleColumns(fields: Field[], { hidden, widths, pinned }: ColumnLayout, viewWidth: number) {
  const visible = fields.flatMap((field, i) =>
    hidden.has(i) ? [] : [{ ...field, i, width: widths.get(i) ?? widthFor(field) }],
  )
  const left = visible.findIndex((f) => f.i === pinned)
  if (left > 0) visible.unshift(...visible.splice(left, 1))
  if (left >= 0 && visible.length > 1) {
    // Keep part of the scrolling area accessible even in a narrow split pane.
    const cap = Math.max(55, Math.floor((viewWidth - gutter) / 2))
    visible[0].width = Math.min(visible[0].width, cap)
  }
  const extra = viewWidth - gutter - visible.reduce((n, f) => n + f.width, 0) - 1
  if (extra > 0 && visible.length) {
    const first = left >= 0 && visible.length > 1 ? 1 : 0
    const share = Math.floor(extra / (visible.length - first))
    for (let i = first; i < visible.length; i++) visible[i].width += share
  }
  return visible
}

// Unmounting a focused input can discard its contents without firing blur.
// Retain the single editing item, even across a large scrollbar jump.
export function gridRange(index: number, pinned = false) {
  if (index < 0 && !pinned) return defaultRangeExtractor
  return (range: Range) => {
    const visible = defaultRangeExtractor(range)
    if (index >= 0 && index < visible[0]) visible.unshift(index)
    else if (index > visible[visible.length - 1] && index < range.count) visible.push(index)
    if (pinned && visible[0] > 0) visible.unshift(0)
    return visible
  }
}
