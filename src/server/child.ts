import { tr } from '../shared/i18n'
import { inLanguage } from './locale'
import { Session, errorText } from './session'
import type { Cell, Profile, ResponsePacket } from '../shared/model'

interface Work {
  language?: unknown
  method: string
  rows?: Cell[][]
  error?: string
  args: any
  config?: { profile: Profile; password: string; sshSecret?: string }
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
  const send = (packet: ResponsePacket) => {
    if (process.parentPort) process.parentPort.postMessage(packet)
    else process.send?.(packet)
  }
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
      process.exit(0)
    }
  }
  active = {}
  let response: ResponsePacket
  try {
    if (job.config) db = new Session(job.config.profile, job.config.password, job.config.sshSecret)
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
  }
  if (active.cancel) await active.cancel
  if (db?.needsRollback && (!response.ok || active.cancel)) response.code = 'TX_FAILED'
  active = undefined
  send(response)
}
if (process.parentPort) process.parentPort.on('message', (e) => void handle(e.data))
else {
  process.on('message', (j: Work) => void handle(j))
  process.on('disconnect', () => process.exit(0))
}
