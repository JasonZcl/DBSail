import { tr } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import type { Cell, Params, TaskProgress } from '../../shared/model'
import type { Bridge } from '../bridge'
import { BulkJobs, ensureRunning } from './bulk'

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (err: unknown) => void
  const promise = new Promise<T>((ok, no) => {
    resolve = ok
    reject = no
  })
  return { promise, resolve, reject }
}

// A batch is acknowledged only when the database worker asks for the next
// one. There is no row queue and no copy of the user's file on the server.
class Upload {
  readonly token = randomUUID()
  readonly completed = deferred<void>()
  private ack = deferred<number>()
  private waiting?: ReturnType<typeof deferred<Cell[][]>>
  private timer?: NodeJS.Timeout
  private offset = 0
  private failure?: Error
  private bytes = 0
  private task?: TaskProgress
  constructor(
    readonly args: Params<'beginImport'>,
    private idle: number,
  ) {}
  async ready() {
    await this.ack.promise
    return { token: this.token }
  }
  pull(done: number, task: TaskProgress) {
    this.task = task
    this.check()
    ensureRunning(task)
    if (done !== this.offset) throw new Error(tr('数据库写入数与上传行数不一致。'))
    task.phase = 'writing'
    task.done = done
    this.waiting = deferred<Cell[][]>()
    this.timer = setTimeout(() => this.stop(tr('导入长时间没有收到数据，已停止。')), this.idle)
    this.timer.unref()
    this.ack.resolve(done)
    return this.waiting.promise
  }
  private check() {
    if (this.failure) throw this.failure
  }
  send(offset: number, rows: Cell[][], finish: boolean) {
    this.check()
    const receiver = this.waiting
    if (!receiver || !this.task || offset !== this.offset)
      throw new Error(tr('重复或乱序的数据批次，请停止并重新导入。'))
    ensureRunning(this.task)
    if (finish) {
      if (offset !== this.args.expected) throw new Error(tr('实际行数与预览不一致，不能完成导入。'))
      this.task.phase = 'finishing'
    } else {
      if (
        !rows.length ||
        rows.some((r) => r.length !== this.args.columns.length) ||
        offset + rows.length > this.args.expected
      )
        throw new Error(tr('导入列数或行数与预览不匹配。'))
      const bytes = Buffer.byteLength(JSON.stringify(rows))
      if (bytes > 8 * 1024 * 1024 || this.bytes + bytes > 4 * 1024 * 1024 * 1024)
        throw new Error(tr('编码后的数据超过单批或单次导入上限。'))
      this.bytes += bytes
      this.offset += rows.length
    }
    clearTimeout(this.timer)
    this.waiting = undefined
    this.ack = deferred<number>()
    receiver.resolve(rows)
    return this.ack.promise
  }
  stop(reason: string) {
    if (this.task?.phase === 'finishing') return
    this.failure ??= new Error(reason)
    clearTimeout(this.timer)
    this.waiting?.reject(this.failure)
  }
  settle(n: number, error?: unknown) {
    clearTimeout(this.timer)
    if (error) this.ack.reject(error)
    else this.ack.resolve(n)
    this.completed.resolve()
  }
}
export class ImportJobs {
  private active = new Map<string, Upload>()
  constructor(
    private jobs: BulkJobs,
    private idle = 60000,
  ) {}
  begin(db: Bridge, args: Params<'beginImport'>) {
    if (db.busy || this.active.has(args.id) || this.jobs.busy(args.id)) throw new Error(tr('所选连接正忙。'))
    const upload = new Upload(args, this.idle)
    this.active.set(args.id, upload)
    const ready = upload.ready()
    const done = this.jobs.run([args.id], 'import', args.expected, (task) =>
      db.request<number>('receiveImport', args, undefined, 3600000, {
        pull: async (n) => upload.pull(n, task),
      }),
    )
    void done.then(
      (n) => {
        this.active.delete(args.id)
        upload.settle(n)
      },
      (err) => {
        this.active.delete(args.id)
        upload.settle(0, err)
      },
    )
    return ready
  }
  send(args: Params<'importBatch'> | Params<'finishImport'>) {
    const upload = this.active.get(args.id)
    if (!upload || args.token !== upload.token)
      throw new Error(tr('导入会话不存在或已过期，请重新预览后再导入。'))
    return 'rows' in args ? upload.send(args.offset, args.rows, false) : upload.send(args.offset, [], true)
  }
  stop(id: string, token?: string) {
    const upload = this.active.get(id)
    if (!upload || (token && token !== upload.token)) return
    upload.stop(tr('已取消文件导入'))
    return upload.completed.promise
  }
  close() {
    for (const upload of this.active.values()) upload.stop(tr('工作区已关闭'))
  }
}
