import type { ObjectHit, ObjectMatches } from '../../shared/model'

export type SearchCursor = { index: number; offset: number }
export const firstPage: SearchCursor = { index: 0, offset: 0 }
export type Hit = ObjectHit & { database: string }
export type ObjectPage = {
  items: Hit[]
  checked: number
  total: number
  errors: { database: string; error: unknown }[]
  current?: string
  stopped?: boolean
  next?: SearchCursor
}
type PageOptions = {
  names: string[]
  start: SearchCursor
  size: number
  serial: boolean
  read: (db: string, offset: number, limit: number, active: () => boolean) => Promise<ObjectMatches>
  current: () => boolean
  stopOnError: (error: unknown) => boolean
  progress: (page: ObjectPage) => void
}

// Read ahead by at most two databases, leaving a slot for tree expansion and
// SQL completion. Consume replies in source order even if they finish out of order.
export async function searchObjectPage(options: PageOptions) {
  const { names, start, size, current, progress, read } = options
  const page: ObjectPage = { items: [], checked: 0, total: names.length - start.index, errors: [] }
  let closed = false
  const active = () => !closed && current()
  const offsetAt = (index: number) => (index === start.index ? start.offset : 0)
  const fetch = async (index: number) => {
    // A full page needs a single extra hit as evidence for a next page.
    try {
      const matches = await read(names[index], offsetAt(index), Math.max(1, size - page.items.length), active)
      return { matches }
    } catch (error) {
      // A speculative read can finish after the user has left the dialog.
      return { error }
    }
  }
  const pending: ReturnType<typeof fetch>[] = []
  try {
    for (let index = start.index; index < names.length && active(); index++) {
      // Finish a large database before reading ahead across its neighbours again.
      const width = options.serial || offsetAt(index) ? 1 : 3
      while (pending.length < width && index + pending.length < names.length)
        pending.push(fetch(index + pending.length))
      const database = names[index]
      progress({ ...page, current: database })
      const reply = await pending.shift()!
      if (!active()) return
      if (!reply.matches) {
        page.errors = [...page.errors, { database, error: reply.error }]
        if (options.stopOnError(reply.error)) {
          page.stopped = true
          break
        }
        continue
      }
      page.checked++
      const { items, more } = reply.matches
      const count = Math.min(items.length, size - page.items.length)
      if (count) page.items = page.items.concat(items.slice(0, count).map((hit) => ({ ...hit, database })))
      if (count < items.length || more) {
        page.next = { index, offset: offsetAt(index) + count }
        break
      }
    }
    if (current()) progress({ ...page })
  } finally {
    closed = true
  }
}
