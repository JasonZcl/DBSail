import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Spawn } from '../server/bridge'
import type { Service } from '../server/service'
import { Store, write } from '../server/store'
import { startWeb } from '../server/web/http'
import { tr } from '../shared/i18n'
import type { WebStatus } from '../shared/model'

type Workspace = Awaited<ReturnType<typeof startWeb>>

// The access key never crosses the renderer bridge. Open the login link only
// through the system browser, keeping the public status safe to copy.
export class LocalWeb {
  private active?: Workspace
  private readonly path: string
  private readonly preference: string
  private linked = true
  private port = 0
  private legacy: Store
  private queue: Promise<unknown> = Promise.resolve()
  constructor(
    root: string,
    private desktop: Service,
    private spawn: Spawn,
    private launch: (url: string) => Promise<void>,
  ) {
    this.path = join(root, 'browser')
    this.preference = join(root, 'browser-workspace.json')
    const id = createHash('sha256').update('local').digest('hex').slice(0, 24)
    this.legacy = new Store(join(this.path, 'users', id), join(this.path, 'shared'), 'local')
    const linked = join(this.path, 'linked', id)
    if (existsSync(linked))
      desktop.localDirectory().track(new Store(linked, join(this.path, 'shared'), 'local'))
    try {
      const config = JSON.parse(readFileSync(this.preference, 'utf8'))
      this.linked = config?.linked === true
      if (Number.isInteger(config?.port) && config.port >= 1024 && config.port <= 65535)
        this.port = config.port
    } catch (error) {
      // Never silently opt a user back into sharing after a damaged preference.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.linked = false
    }
  }
  private status(): WebStatus {
    let legacy = 0
    try {
      legacy = this.legacy.profiles.length
    } catch {
      legacy = -1
    }
    return {
      running: !!this.active,
      linked: this.linked,
      origin: this.active?.origin,
      legacy,
      ...(this.active?.activity() ?? { connected: 0, transactions: 0, busy: false }),
    }
  }
  private async start() {
    const options = {
      root: this.path,
      spawn: this.spawn,
      directory: this.linked ? this.desktop.localDirectory() : undefined,
    }
    // Reuse the origin for local drafts when possible. The random access key
    // changes on every start even if the port is unchanged.
    const active = await startWeb({ ...options, port: this.port }).catch((error) => {
      if (this.port && error.code === 'EADDRINUSE') return startWeb(options)
      throw error
    })
    try {
      this.port = Number(new URL(active.origin).port)
      write(this.preference, { linked: this.linked, port: this.port })
      this.active = active
    } catch (error) {
      await active.close()
      throw error
    }
  }
  command(action: unknown) {
    const next = this.queue.then(() => this.run(action))
    this.queue = next.catch(() => {})
    return next
  }
  private async run(action: unknown) {
    switch (action) {
      case 'status':
        break
      case 'merge': {
        if (!this.linked) throw Error(tr('请先选择同步桌面连接。'))
        const merged = this.desktop.mergeBrowser(this.legacy)
        return { ...this.status(), merged }
      }
      case 'open':
      case 'start':
        if (!this.active) await this.start()
        if (action === 'open') {
          try {
            await this.launch(this.active!.url)
          } catch {
            throw Error(tr('无法打开系统浏览器，请检查默认浏览器设置。'))
          }
        }
        break
      case 'stop': {
        const status = this.status()
        if (status.busy || status.transactions)
          throw Error(tr('浏览器中还有事务或任务，请先处理再停止服务。'))
        await this.close()
        break
      }
      case 'sync':
      case 'independent':
        if (this.active) throw Error(tr('请先停止服务再切换连接模式。'))
        write(this.preference, { linked: action === 'sync', port: this.port })
        this.linked = action === 'sync'
        break
      default:
        throw Error(tr('不支持的操作'))
    }
    return this.status()
  }
  async close() {
    const current = this.active
    this.active = undefined
    await current?.close()
  }
}
