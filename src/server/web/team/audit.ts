import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { splitSql, verb } from '../../../shared/sql/statements'
import type { Method, Params, Profile, ResponsePacket, QueryReply } from '../../../shared/model'
import type { AuditItem } from '../../../shared/workspace'

const actions = new Set<Method>([
  'save',
  'remove',
  'test',
  'importProfiles',
  'connect',
  'disconnect',
  'transaction',
  'execute',
  'apply',
  'import',
  'beginImport',
  'finishImport',
  'abortImport',
  'transfer',
  'backup',
  'restore',
  'exportTable',
  'indexExport',
  'mongoExport',
  'saveScript',
  'deleteScript',
  'teamAccount',
  'teamPublish',
  'teamRevoke',
  'teamReview',
  'resetDemo',
  'graphQuery',
  'indexSearch',
  'mongoFind',
  'redisRead',
  'metricQuery',
  'shareReport',
  'revokeShare',
  'saveReport',
  'removeReport',
  'browse',
  'compareRows',
  'findValue',
  'clearHistory',
  'removeHistory',
])
export class Audit {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS audit(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
      target TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL, duration INTEGER NOT NULL, count INTEGER NOT NULL, fingerprint TEXT
    );
    CREATE INDEX IF NOT EXISTS audit_actor ON audit(actor,sequence);`)
  }
  list(a: Params<'teamAudit'>) {
    const term = (a.search ?? '').toLowerCase()
    return this.db
      .prepare(
        `SELECT * FROM audit WHERE sequence<? AND (actor=? OR ?='') AND (status=? OR ?='')
      AND instr(lower(action||' '||target||' '||summary||' '||ifnull(fingerprint,'')),?)>0 ORDER BY sequence DESC LIMIT 100`,
      )
      .all(
        a.before ?? Number.MAX_SAFE_INTEGER,
        a.actor ?? '',
        a.actor ?? '',
        a.status ?? '',
        a.status ?? '',
        term,
      ) as unknown as AuditItem[]
  }
  event(
    actor: string,
    action: string,
    status: AuditItem['status'] = 'ok',
    target = '',
    summary = '',
    duration = 0,
    count = 0,
    fingerprint = '',
  ) {
    const row = this.db
      .prepare(
        'INSERT INTO audit(time,actor,action,target,summary,status,duration,count,fingerprint) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        Date.now(),
        actor,
        action,
        target.slice(0, 300),
        summary.slice(0, 300),
        status,
        duration,
        count,
        fingerprint,
      )
    if (Number(row.lastInsertRowid) % 1000 === 0)
      this.db.prepare('DELETE FROM audit WHERE sequence<=?').run(Number(row.lastInsertRowid) - 100000)
  }
  // Arguments here have already passed the route schema. Never log arbitrary
  // payloads, database errors, query literals, parameter values or credentials.
  begin(actor: string, method: Method, args: any, p?: Profile) {
    if (!actions.has(method)) return
    const time = Date.now()
    const target = p
      ? [p.name, p.database, p.schema].filter(Boolean).join(' / ')
      : method === 'teamAccount'
        ? args.name
        : method.startsWith('team')
          ? (args.id ?? args.source ?? '')
          : ''
    let summary = '',
      fingerprint = ''
    if (method === 'execute' && p) {
      summary = splitSql(args.sql, p.engine)
        .slice(0, 12)
        .map((s) => {
          const op = verb(s)
          return /^[A-Z]{2,24}$/.test(op) ? op : 'SQL'
        })
        .join(' · ')
      fingerprint = createHash('sha256').update(args.sql).digest('hex').slice(0, 20)
    } else if (['transaction', 'teamAccount', 'teamReview'].includes(method)) summary = args.action
    else if (typeof args?.table === 'string') summary = args.table
    return (result: ResponsePacket) => {
      const results = method === 'execute' ? (result.data as QueryReply | undefined)?.results : undefined
      const status =
        result.code === 'APPROVAL_PENDING'
          ? 'pending'
          : result.code === 'FORBIDDEN' || result.code === 'SOURCE_CHANGED'
            ? 'blocked'
            : !result.ok || results?.some((r) => r.error)
              ? 'error'
              : 'ok'
      const count =
        results?.reduce((n, r) => n + (r.fields.length ? r.rows.length : r.affected), 0) ??
        (typeof result.data === 'number' ? result.data : 0)
      this.event(actor, method, status, target, summary, Date.now() - time, count, fingerprint)
    }
  }
}
