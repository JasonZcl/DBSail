import { tr } from '../shared/i18n'
import { inLanguage } from './locale'
import { language, type Language } from '../shared/i18n'
import { fork } from 'node:child_process'
import { join } from 'node:path'
import type { Cell, Profile, ResponsePacket } from '../shared/model'

export interface Channel {
  post(msg: unknown): void
  kill(): void
  onMessage(fn: (packet: ResponsePacket) => void): void
  onExit(fn: () => void): void
}
export type Spawn = () => Channel
export const spawnNode: Spawn = () => {
  const proc = fork(
    join(typeof __dirname === 'string' ? __dirname : join(process.cwd(), 'dist'), 'child.cjs'),
    [],
    {
      serialization: 'advanced',
      silent: true,
      execArgv: [],
      env: {
        ...process.env,
        DBSAIL_USERS: '',
        DBSAIL_KEY: '',
        DBSAIL_CERT: '',
        DBSAIL_TOKEN: '',
        DBSAIL_IDENTITY: '',
        DBSAIL_ADMINS: '',
        DBSAIL_PUBLIC_SHARES: '',
      },
    },
  )
  proc.stdout?.resume()
  proc.stderr?.resume()
  return {
    post: (msg) => {
      if (proc.connected) proc.send(msg as object)
    },
    kill: () => {
      if (proc.exitCode === null) proc.kill()
    },
    onMessage: (fn) => proc.on('message', fn),
    onExit: (fn) => {
      proc.once('exit', fn)
      proc.once('error', fn)
    },
  }
}
export class AppError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly connection?: string,
    readonly changeIndex?: number,
  ) {
    super(message)
  }
}
export type PullRows = (written: number) => Promise<Cell[][]>
type Task = {
  language: Language
  method: string
  pull?: PullRows
  report?: (n: number, total: number) => void
  resolve: (value: any) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
  cancel?: string
  waiting?: { start: () => void; cancel: () => void }
}
export class Bridge {
  private channel: Channel
  private task?: Task
  private dead = false
  readonly exited: Promise<void>
  private timer?: NodeJS.Timeout
  constructor(
    spawn: Spawn,
    readonly engine: Profile['engine'],
    private readonly closed: () => void,
  ) {
    this.channel = spawn()
    this.channel.onMessage((packet) =>
      inLanguage(this.task?.language, () => {
        if (packet.code === 'PROGRESS') {
          const { done, total } = packet.data as { done: number; total: number }
          this.task?.report?.(done, total)
          return
        }
        if (packet.code === 'PULL') {
          const active = this.task
          if (!active?.pull) return
          const respond = (data: unknown) => {
            if (this.task === active) this.channel.post(data)
          }
          void active.pull(Number(packet.data)).then(
            (rows) => respond({ method: 'rows', rows }),
            (error) =>
              respond({
                method: 'rows',
                error: error instanceof Error ? error.message : tr('读取来源表失败'),
              }),
          )
          return
        }
        const task = this.take()
        if (!task) return
        if (packet.code === 'DISCONNECTED') this.close()
        if (task.cancel)
          task.reject(new AppError(task.cancel + tr('。已完成的语句可能已生效，请核对结果。'), packet.code))
        else if (packet.ok) task.resolve(packet.data)
        else
          task.reject(
            new AppError(packet.error || tr('数据库操作失败'), packet.code, undefined, packet.changeIndex),
          )
      }),
    )
    this.exited = new Promise((resolve) =>
      this.channel.onExit(() => {
        inLanguage(this.task?.language, () => this.finish(tr('数据库连接已断开，请重新连接')))
        resolve()
      }),
    )
  }
  get busy() {
    return !!this.task
  }
  private take() {
    const job = this.task
    if (job) clearTimeout(job.timer)
    if (job?.waiting) queueMicrotask(job.waiting.start)
    this.task = undefined
    return job
  }
  private finish(reason: string) {
    if (this.timer) clearTimeout(this.timer)
    if (this.dead) return
    this.dead = true
    this.closed()
    this.take()?.reject(new AppError(reason, 'DISCONNECTED'))
  }
  request<T>(
    method: string,
    args: unknown,
    config?: { profile: Profile; password: string; sshSecret?: string },
    ms = 60000,
    hooks: Pick<Task, 'pull' | 'report'> = {},
  ) {
    if (this.dead) throw new AppError(tr('请先连接数据库'), 'DISCONNECTED')
    // An idle SQL worker can be borrowed by the explorer. Let one user
    // action follow that read. Never queue behind or replay another SQL job.
    const reader = this.task
    if (reader?.method === 'pgBrowse' && method !== 'pgBrowse' && !reader.waiting) {
      const locale = language()
      return new Promise<T>((resolve, reject) => {
        reader.waiting = {
          start: () =>
            inLanguage(locale, () => {
              try {
                resolve(this.request<T>(method, args, config, ms, hooks))
              } catch (error) {
                reject(error)
              }
            }),
          cancel: () => reject(new AppError(tr('操作已取消'))),
        }
      })
    }
    if (this.task) throw new AppError(tr('该连接正在执行操作，请稍候或取消正在运行的查询'))
    return new Promise<T>((resolve, reject) => {
      this.task = {
        language: language(),
        method,
        resolve,
        reject,
        ...hooks,
        timer: setTimeout(() => this.cancelRunning(tr('操作超时')), ms),
      }
      try {
        this.channel.post({ method, args, config, language: language() })
      } catch (e) {
        this.take()
        reject(e)
      }
    })
  }
  stopBackup() {
    if (!this.dead && this.task?.report)
      this.channel.post({ method: 'cancel', language: this.task?.language })
  }
  cancel(reason = tr('操作已取消')) {
    if (this.task?.waiting) {
      this.task.waiting.cancel()
      this.task.waiting = undefined
      return
    }
    this.cancelRunning(reason)
  }
  private cancelRunning(reason: string) {
    const task = this.task
    if (!task || task.cancel) return
    task.cancel = reason
    clearTimeout(task.timer)
    const forced = () => {
      this.finish(reason + tr('，连接已断开。请重新连接，核对已完成的语句和事务。'))
      this.channel.kill()
    }
    // SQLite may be blocked inside a native sqlite3_step(). The dedicated
    // process is the cancellation boundary, even for recursive statements.
    // A canceled BEGIN or COMMIT has no reliable transaction state. Do
    // not allow a different operation to reuse that connection.
    if (this.engine === 'sqlite' || task.method === 'transaction') return forced()
    this.channel.post({ method: 'cancel', language: this.task?.language })
    task.timer = setTimeout(forced, 3500)
  }
  close() {
    if (this.dead) return
    const running = this.busy
    this.finish(tr('连接已关闭'))
    if (running) this.channel.kill()
    else {
      this.timer = setTimeout(() => this.channel.kill(), 1500)
      this.timer.unref()
      this.channel.post({ method: 'close' })
    }
  }
}
