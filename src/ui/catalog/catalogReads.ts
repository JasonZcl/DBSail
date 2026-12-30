import { databaseKey } from '../../shared/connections/connectionScope'

// Expansion, completion and search share one pool. Different databases can
// load in parallel. A second request to the same database must wait even
// when the first caller has closed its dialog or stopped displaying results.
export class CatalogReads {
  private readonly active = new Set<string>()
  private readonly waiting: { key: string; resume: () => void }[] = []
  async run<T>(id: string, db: string, read: () => Promise<T>): Promise<T> {
    const key = databaseKey(id, db)
    if (this.active.has(key) || this.active.size >= 4) {
      await new Promise<void>((resume) => this.waiting.push({ key, resume }))
    } else this.active.add(key)
    try {
      return await read()
    } finally {
      this.active.delete(key)
      const index = this.waiting.findIndex((job) => !this.active.has(job.key))
      if (index !== -1) {
        const [next] = this.waiting.splice(index, 1)
        this.active.add(next.key)
        next.resume()
      }
    }
  }
}
export const catalogReads = new CatalogReads()
