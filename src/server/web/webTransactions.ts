import { isSource, validSessionId } from '../../shared/connections/connectionScope'
import { tr } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ResponsePacket } from '../../shared/model'
import { AppError } from '../bridge'

// This coordinates pages of one authenticated user. It does not grant access
// to an account or a database. Never persist the per-transaction handles.
export const pageTransactions = z
  .record(z.string().refine(validSessionId), z.uuid())
  .refine((entries) => Object.keys(entries).length <= 256)
  .optional()
export type PageTransactions = z.infer<typeof pageTransactions>
// The client supplies versions only for the sources involved in a request.
// These are stale-page checks, separate from authentication and transaction ownership.
export const sourceVersions = z
  .record(z.string().refine(isSource), z.uuid())
  .refine((entries) => Object.keys(entries).length <= 4)
  .optional()
type Claim = { ticket?: string; challenge: string }
export class WebTransactions {
  private active = new Map<string, Claim>()
  private owner(id: string, page: PageTransactions) {
    const current = this.active.get(id)
    const ticket = page && Object.hasOwn(page, id) ? page[id] : undefined
    // Older clients did not send a map. Their transactions may only be
    // operated on by other old clients unless explicitly resumed.
    return current ? (page ? !!ticket && current.ticket === ticket : !current.ticket) : !ticket
  }
  check(id: string, page: PageTransactions, connect = false, resume?: string): ResponsePacket | undefined {
    const current = this.active.get(id)
    if (resume) {
      if (page && connect && current?.challenge === resume) return
      throw new AppError(tr('该事务已结束或已被接管，请重新确认连接状态。'), 'DISCONNECTED')
    }
    if (this.owner(id, page)) return
    if (!current) {
      // A stale write must not silently run in autocommit after the new
      // owner has ended this transaction. Only a reconnect can clear it.
      if (connect) return
      return {
        ok: false,
        code: 'TX_CHANGED',
        error: tr('原事务已结束，此次操作未执行。请重新连接后核对数据。'),
        connection: id,
      }
    }
    return {
      ok: false,
      code: 'TX_BUSY',
      connection: id,
      error: tr('同一账号的其他页面正在使用手动事务。请回到原页面处理，或点击左侧连接接管事务。'),
      resume: connect && page ? current.challenge : undefined,
    }
  }
  claim(id: string, page: PageTransactions, takeover = false) {
    if (!takeover && this.active.has(id)) throw new Error(tr('事务已开启'))
    this.active.set(id, { ticket: page ? randomUUID() : undefined, challenge: randomUUID() })
  }
  clear(id: string) {
    this.active.delete(id)
  }
  state(id: string) {
    return { connection: id, ticket: this.active.get(id)?.ticket }
  }
  // If other pages hold transactions, leave their connections alive and
  // roll back only the ones the signing-out page controls.
  ownedIfShared(page: PageTransactions) {
    const ids = Array.from(this.active.keys())
    const owned = ids.filter((id) => this.owner(id, page))
    if (owned.length !== ids.length) return owned
  }
}
