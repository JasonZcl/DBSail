import { DuckFile, DuckDriver } from './drivers/sql/duckdb'
import { tr } from '../shared/i18n'
import { inLanguage } from './locale'
import { Session, errorText, ChangeError } from './session'
import type { Cell, Profile, ResponsePacket } from '../shared/model'

interface Work {
  slot?: number
  language?: unknown
  method: string
  rows?: Cell[][]
  error?: string
  args: any
  config?: { profile: Profile; password: string; sshSecret?: string }
}

const duckFile = new DuckFile()
const slots = new Map<number, ReturnType<typeof createSlot>>()
function createSlot(slot: number) {
  function send(packet: ResponsePacket & { released?: boolean }) {
    const msg = slot ? { ...packet, slot } : packet
    if (process.parentPort) process.parentPort.postMessage(msg)
    else process.send?.(msg)
  }
  let db: Session | undefined
  let incoming: { resolve: (rows: Cell[][]) => void; reject: (err: Error) => void } | undefined
  // Keep a cancellation request scoped to one job, even if the killer
  // connection takes longer to establish than the original statement.
  let active: { cancel?: Promise<void> } | undefined
  function handle(job: Work) {
    return inLanguage(job.language, () => dispatch(job))
  }
  async function dispatch(job: Work) {
    if (job.method === 'rows') {
      const next = incoming
      incoming = undefined
      if (job.error) next?.reject(new Error(job.error))
      else next?.resolve(job.rows ?? [])
      return
    }
    if (job.method === 'cancel') {
      incoming?.reject(new Error(tr('任务已取消')))
      incoming = undefined
      if (active && db) active.cancel ??= db.cancel().catch(() => {})
      return
    }
    if (job.method === 'close') {
      try {
        await db?.close()
      } finally {
        if (!slot) process.exit(0)
        slots.delete(slot)
        send({ ok: true, released: true })
      }
    }
    active = {}
    let response: ResponsePacket
    try {
      if (job.config) {
        db = new Session(job.config.profile, job.config.password, job.config.sshSecret)
        if (slot && db.db instanceof DuckDriver) db.db.file = duckFile
      }
      if (!db) throw new Error(tr('尚未建立连接'))
      const pull = (written: number) =>
        new Promise<Cell[][]>((resolve, reject) => {
          incoming = { resolve, reject }
          send({ ok: true, code: 'PULL', data: written })
        })
      const report = (done: number, total: number) =>
        send({ ok: true, code: 'PROGRESS', data: { done, total } })
      response = { ok: true, data: await db.dispatch(job.method, job.args, pull, report) }
    } catch (e) {
      response = { ok: false, error: errorText(e) }
      if (e instanceof ChangeError) {
        response.code = e.conflict ? 'ROW_CONFLICT' : 'CHANGE_FAILED'
        response.changeIndex = e.index
      }
    }
    if (active.cancel) await active.cancel
    if (!job.config && db?.disconnected) {
      response = {
        ok: false,
        code: 'DISCONNECTED',
        error: tr('数据库会话已断开。操作未自动重试，请重新连接并核对结果。'),
      }
    } else if (db?.needsRollback && (!response.ok || active.cancel)) response.code = 'TX_FAILED'
    active = undefined
    send(response)
  }

  let pending: Promise<void> | undefined
  return async (job: Work) => {
    if (job.method === 'rows' || job.method === 'cancel') return handle(job)
    if (job.method === 'close' && slot && pending) {
      await handle({ ...job, method: 'cancel' })
      await pending
    }
    const task = (pending = handle(job))
    try {
      await task
    } finally {
      if (pending === task) pending = undefined
    }
  }
}
function handle(job: Work) {
  const slot = job.slot ?? 0
  let consume = slots.get(slot)
  if (!consume) {
    if (slot && job.config?.profile.engine !== 'duckdb') return
    consume = createSlot(slot)
    slots.set(slot, consume)
  }
  return consume(job)
}
if (process.parentPort) process.parentPort.on('message', (e) => void handle(e.data))
else {
  process.on('message', (j: Work) => void handle(j))
  process.on('disconnect', () => process.exit(0))
}
