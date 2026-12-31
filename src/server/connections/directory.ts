import { randomUUID } from 'node:crypto'
import { tr } from '../../shared/i18n'
import { sourceId } from '../../shared/connections/connectionScope'
import type { Profile } from '../../shared/model'
import type { Spawn } from '../bridge'
import { DuckChannels } from '../duckChannels'
import type { Store, Vault } from '../store'

interface Client {
  store: Store
  idle(id: string): boolean
  disconnect(id: string): Promise<void>
}

// The paired browser is an in-process client. Only connection records, the
// credential cache and the DuckDB process pool cross this boundary. Sessions,
// transactions, files for download and SQL history belong to their own Service.
export class ConnectionDirectory {
  readonly passwords = new Map<string, string>()
  readonly sshSecrets = new Map<string, string>()
  readonly versions = new Map<string, string>()
  readonly ducks: DuckChannels
  revision: string = randomUUID()
  private clients = new Set<Client>()
  private references = new Map<string, Store>()
  private changing = new Set<string>()
  private users = new Map<string, number>()
  constructor(
    readonly store: Store,
    spawn: Spawn,
    readonly vault?: Vault,
  ) {
    this.ducks = new DuckChannels(spawn)
  }
  track(store: Store) {
    this.references.set(store.root, store)
  }
  attach(client: Client) {
    this.clients.add(client)
    this.track(client.store)
    return () => {
      this.clients.delete(client)
    }
  }
  pin(previous: Profile, next: Profile) {
    for (const store of this.references.values()) store.pinSourceReferences(previous, next)
  }
  // Reserve a whole source (including child database/schema targets) before
  // awaiting OS decryption or driver I/O. Reads may overlap with other reads.
  reserve(ids: (string | undefined)[], mutation: boolean) {
    const keys = [...new Set(ids.filter((id): id is string => !!id).map(sourceId))]
    for (const key of keys) {
      if (this.changing.has(key)) throw Error(tr('正在连接或保存配置，请稍候'))
      if (mutation && (this.users.has(key) || [...this.clients].some((c) => !c.idle(key))))
        throw Error(tr('此连接在其他窗口有未结束的事务或任务，请先处理再修改。'))
    }
    for (const key of keys) {
      if (mutation) this.changing.add(key)
      else this.users.set(key, (this.users.get(key) ?? 0) + 1)
    }
    return () => {
      for (const key of keys) {
        if (mutation) this.changing.delete(key)
        else {
          const left = (this.users.get(key) ?? 1) - 1
          if (left) this.users.set(key, left)
          else this.users.delete(key)
        }
      }
    }
  }
  notify() {
    this.revision = randomUUID()
  }
  async invalidate(id: string) {
    this.versions.delete(id)
    this.passwords.delete(id)
    this.sshSecrets.delete(id)
    this.notify()
    await Promise.all([...this.clients].map((c) => c.disconnect(id)))
  }
  clear() {
    this.passwords.clear()
    this.sshSecrets.clear()
  }
}
