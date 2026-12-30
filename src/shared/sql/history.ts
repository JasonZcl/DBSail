import type { HistoryEntry } from '../model'

export type HistoryFilter = {
  profile: string
  outcome: 'any' | 'success' | 'failure'
  range: 'all' | 'today' | 'week' | 'month'
  duration: number
  sort: 'newest' | 'slowest' | 'rows'
}
export const historyDefaults: HistoryFilter = {
  profile: '',
  outcome: 'any',
  range: 'all',
  duration: 0,
  sort: 'newest',
}

export function historyResults(
  entries: HistoryEntry[],
  search: string,
  filter: HistoryFilter,
  now = Date.now(),
) {
  const q = search.trim().toLowerCase()
  const since =
    filter.range === 'all'
      ? 0
      : filter.range === 'today'
        ? new Date(now).setHours(0, 0, 0, 0)
        : now - (filter.range === 'week' ? 7 : 30) * 86400000
  const selected = entries.filter(
    (h) =>
      (!filter.profile || filter.profile === h.profile) &&
      h.time >= since &&
      h.duration >= filter.duration &&
      (filter.outcome === 'any' || (filter.outcome === 'failure') === !!h.error) &&
      (!q || [h.name, h.sql, h.error].some((value) => value?.toLowerCase().includes(q))),
  )
  return selected.sort(
    (a, b) =>
      (filter.sort === 'slowest'
        ? b.duration - a.duration
        : filter.sort === 'rows'
          ? b.count - a.count
          : 0) || b.time - a.time,
  )
}
