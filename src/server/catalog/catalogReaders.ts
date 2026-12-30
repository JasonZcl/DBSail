import { sourceId } from '../../shared/connections/connectionScope'
import type { Bridge } from '../bridge'

// Readers have no user transaction or open tab. A short-lived reader can be
// handed to the first query for that database. Never evict editing sessions.
export class CatalogReaders {
  private idle = new Map<string, { worker: Bridge; timer: NodeJS.Timeout }>()
  take(key: string) {
    const entry = this.idle.get(key)
    if (!entry) return
    clearTimeout(entry.timer)
    this.idle.delete(key)
    return entry.worker
  }
  park(key: string, worker: Bridge) {
    this.take(key)?.close()
    while (this.idle.size >= 4) this.take(this.idle.keys().next().value!)?.close()
    const timer = setTimeout(() => this.take(key)?.close(), 60000)
    timer.unref()
    this.idle.set(key, { worker, timer })
  }
  forget(worker: Bridge) {
    for (const [key, entry] of this.idle) if (entry.worker === worker) this.take(key)
  }
  close(id: string) {
    for (const key of this.idle.keys()) if (sourceId(key) === id) this.take(key)?.close()
  }
}
