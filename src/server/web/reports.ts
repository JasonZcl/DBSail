import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { tr } from '../../shared/i18n'
import type { Params } from '../../shared/model'
import type { Report, ReportData, Reports, SharedView } from '../../shared/workspace'
import { AppError } from '../bridge'

const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const pack = (data: ReportData) => {
  const text = JSON.stringify(data)
  if (Buffer.byteLength(text) > 1024 * 1024) throw Error(tr('结果超过 1 MiB，请减少行数或列数。'))
  return text
}
// Snapshots contain selected columns and cells only. Never persist a query,
// driver handle, source name, SQL parameter or connection credential here.
export class ReportBook {
  private db: DatabaseSync
  constructor(
    root: string,
    readonly publicShares: boolean,
  ) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(root, 'reports.sqlite'))
    this.db.exec(`
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,owner TEXT NOT NULL,updated INTEGER NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS reports_owner ON reports(owner,updated);
      CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY,owner TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,
        membersOnly INTEGER NOT NULL,hash TEXT UNIQUE NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS links_owner ON links(owner,expires);`)
    this.expire()
    if (!publicShares) this.db.exec('DELETE FROM links WHERE membersOnly=0')
  }
  close() {
    this.db.close()
  }
  expire() {
    this.db.prepare('DELETE FROM links WHERE expires<=?').run(Date.now())
  }
  list(owner: string): Reports {
    this.expire()
    const reports = this.db
      .prepare('SELECT * FROM reports WHERE owner=? ORDER BY updated DESC')
      .all(owner)
      .map((r) => ({ ...JSON.parse(String(r.data)), id: r.id, updated: r.updated }) as Report)
    const shares = this.db
      .prepare('SELECT * FROM links WHERE owner=? ORDER BY created DESC')
      .all(owner)
      .map((r) => {
        const data: ReportData = JSON.parse(String(r.data))
        return {
          id: String(r.id),
          title: data.title,
          created: Number(r.created),
          expires: Number(r.expires),
          rows: data.rows.length,
          membersOnly: !!r.membersOnly,
        }
      })
    return { reports, shares }
  }
  save(owner: string, args: Params<'saveReport'>): Report {
    const data = pack(args.data)
    const id = args.id ?? randomUUID()
    const used = this.db
      .prepare(
        'SELECT count(*) AS n,sum(length(CAST(data AS BLOB))) AS bytes FROM reports WHERE owner=? AND id<>?',
      )
      .get(owner, id)!
    if (Number(used.n) >= 30 || Number(used.bytes) + Buffer.byteLength(data) > 8 * 1024 * 1024)
      throw Error(tr('仪表板最多保存 30 份报表，共 8 MiB。请先整理旧报表。'))
    const updated = Math.max(Date.now(), (args.updated ?? 0) + 1)
    if (args.id) {
      if (
        !args.updated ||
        !this.db
          .prepare('UPDATE reports SET updated=?,data=? WHERE owner=? AND id=? AND updated=?')
          .run(updated, data, owner, id, args.updated).changes
      )
        throw Error(tr('报表已更新或删除，请刷新仪表板。'))
    } else this.db.prepare('INSERT INTO reports VALUES(?,?,?,?)').run(id, owner, updated, data)
    return { ...args.data, id, updated }
  }
  remove(owner: string, a: Params<'removeReport'>) {
    if (
      !this.db.prepare('DELETE FROM reports WHERE owner=? AND id=? AND updated=?').run(owner, a.id, a.updated)
        .changes
    )
      throw Error(tr('报表已更新或删除，请刷新仪表板。'))
  }
  share(owner: string, a: Params<'shareReport'>) {
    if (!a.membersOnly && !this.publicShares)
      throw new AppError(tr('此服务器仅允许团队成员查看分享。'), 'FORBIDDEN')
    this.expire()
    if (Number(this.db.prepare('SELECT count(*) AS n FROM links WHERE owner=?').get(owner)!.n) >= 30)
      throw Error(tr('最多保留 30 个有效链接，请先撤销旧链接。'))
    const token = randomBytes(32).toString('base64url'),
      now = Date.now()
    const expires = now + a.minutes * 60000
    this.db
      .prepare('INSERT INTO links(id,owner,created,expires,membersOnly,hash,data) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(), owner, now, expires, Number(a.membersOnly), digest(token), pack(a.data))
    return { token, expires }
  }
  revoke(owner: string, id: string) {
    if (!this.db.prepare('DELETE FROM links WHERE owner=? AND id=?').run(owner, id).changes)
      throw Error(tr('分享已撤销或过期。'))
  }
  revokeAll(owner: string) {
    this.db.prepare('DELETE FROM links WHERE owner=?').run(owner)
  }
  open(token: string, signedIn: boolean, enabled?: (name: string) => boolean): SharedView | undefined {
    if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return
    const row = this.db
      .prepare('SELECT owner,created,expires,membersOnly,data FROM links WHERE hash=? AND expires>?')
      .get(digest(token), Date.now())
    if (!row || (!row.membersOnly && !this.publicShares) || (enabled && !enabled(String(row.owner)))) return
    if (row.membersOnly && !signedIn) throw new AppError(tr('请使用团队账号查看分享。'), 'AUTH')
    return { created: Number(row.created), expires: Number(row.expires), data: JSON.parse(String(row.data)) }
  }
}
