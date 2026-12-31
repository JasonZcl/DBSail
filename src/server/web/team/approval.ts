import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { tr } from '../../../shared/i18n'
import { productionTarget } from '../../../shared/connections/production'
import { sourceId, targetLabel } from '../../../shared/connections/connectionScope'
import { containsCredentials } from '../../../shared/sql/queryPrivacy'
import type { ExecArgs, Profile, Params } from '../../../shared/model'
import type { Approval } from '../../../shared/workspace'
import { AppError } from '../../bridge'

export class Reviews {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY, requester TEXT NOT NULL, reviewer TEXT, target TEXT NOT NULL, source TEXT NOT NULL,
        sql TEXT NOT NULL, parameters TEXT NOT NULL, digest TEXT NOT NULL,
        created INTEGER NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL,
        comment TEXT NOT NULL DEFAULT '', decided INTEGER
      );
      CREATE INDEX IF NOT EXISTS request_lookup ON approvals(requester,digest,state);
    `)
    // Early development workspaces did not keep the source key. Those
    // approvals cannot safely survive a change to the published source.
    if (
      !db
        .prepare('PRAGMA table_info(approvals)')
        .all()
        .some((row) => row.name === 'source')
    ) {
      db.exec(
        "ALTER TABLE approvals ADD COLUMN source TEXT NOT NULL DEFAULT ''; UPDATE approvals SET state='cancelled' WHERE state IN ('pending','approved')",
      )
    }
    this.expire()
  }
  revokeSource(id: string) {
    this.db
      .prepare("UPDATE approvals SET state='cancelled' WHERE source=? AND state IN ('pending','approved')")
      .run(id)
  }
  recheckAccess(active: (name: string) => boolean, reviewer: (name: string) => boolean) {
    for (const r of this.db
      .prepare("SELECT id,requester,reviewer FROM approvals WHERE state IN ('pending','approved')")
      .all()) {
      if (!active(String(r.requester)) || (r.reviewer && !reviewer(String(r.reviewer))))
        this.db.prepare("UPDATE approvals SET state='cancelled' WHERE id=?").run(r.id)
    }
  }
  private expire() {
    const now = Date.now()
    this.db
      .prepare("UPDATE approvals SET state='expired' WHERE expires<=? AND state IN ('pending','approved')")
      .run(now)
    // Review text has a shorter lifetime than the audit trail.
    this.db.prepare('DELETE FROM approvals WHERE expires<?').run(now - 7 * 86400000)
  }
  list(user: string, canReview: boolean): Approval[] {
    this.expire()
    return this.db
      .prepare(
        `SELECT id,requester,reviewer,target,sql,parameters,created,expires,state,comment,decided
     FROM approvals WHERE requester=? OR ? ORDER BY (state='pending') DESC, created DESC LIMIT 100`,
      )
      .all(user, Number(canReview))
      .map((row) => ({ ...row, parameters: JSON.parse(String(row.parameters)) })) as unknown as Approval[]
  }
  decide(user: string, canReview: boolean, a: Params<'teamReview'>) {
    this.expire()
    const mine = this.db
      .prepare("SELECT requester FROM approvals WHERE id=? AND state IN ('pending','approved')")
      .get(a.id)?.requester
    if (!mine) throw new AppError(tr('审批已过期或状态已更新，请刷新。'), 'STALE')
    if (a.action === 'cancel') {
      if (mine !== user) throw new AppError(tr('只能撤销自己的申请。'), 'FORBIDDEN')
      this.db.prepare("UPDATE approvals SET state='cancelled',decided=? WHERE id=?").run(Date.now(), a.id)
      return
    }
    if (!canReview || mine === user) throw new AppError(tr('需要由另一位审核员或管理员审批。'), 'FORBIDDEN')
    const changed = this.db
      .prepare(
        "UPDATE approvals SET state=?,reviewer=?,comment=?,decided=? WHERE id=? AND state='pending' AND expires>?",
      )
      .run(
        a.action === 'approve' ? 'approved' : 'denied',
        user,
        a.comment,
        Date.now(),
        a.id,
        Date.now(),
      ).changes
    if (!changed) throw new AppError(tr('审批已过期或状态已更新，请刷新。'), 'STALE')
  }
  revoke(name: string) {
    this.db
      .prepare(
        "UPDATE approvals SET state='cancelled' WHERE (requester=? OR reviewer=?) AND state IN ('pending','approved')",
      )
      .run(name, name)
  }
  // A UI confirmation cannot substitute for the independent server-side grant.
  // Include all bound values in the digest, but never persist those values.
  authorize(user: string, profile: Profile, args: ExecArgs, version?: number) {
    if (
      profile.readOnly ||
      args.explain ||
      !args.approved ||
      !args.confirmedTarget ||
      productionTarget(profile, args.object) !== args.confirmedTarget
    )
      throw new AppError(
        tr('生产环境目标未确认或已更改，本次未写入。请重新核对连接、数据库和架构。'),
        'FORBIDDEN',
      )
    if (args.sql.length > 64000 || containsCredentials(args.sql, profile.engine))
      throw new AppError(tr('含凭据或超过 64,000 字符的 SQL 无法提交审批。'), 'FORBIDDEN')
    this.expire()
    const digest = createHash('sha256')
      .update(
        JSON.stringify([
          user,
          profile.id,
          profile.binding,
          profile.engine,
          profile.env,
          profile.authDatabase,
          profile.tls,
          profile.ca,
          profile.serverKey,
          version,
          args.confirmedTarget,
          args.sql,
          args.parameters ?? [],
        ]),
      )
      .digest('hex')
    const prior = this.db
      .prepare(
        "SELECT id,state FROM approvals WHERE requester=? AND digest=? AND state IN ('approved','pending') AND expires>?",
      )
      .get(user, digest, Date.now())
    if (prior?.state === 'approved') {
      const consumed = this.db
        .prepare(
          "UPDATE approvals SET state='used' WHERE id=? AND state='approved' AND expires>? AND reviewer<>requester",
        )
        .run(prior.id, Date.now()).changes
      if (consumed) return
    }
    if (!prior) {
      if (!args.requestReview) throw new AppError(tr('请先从查询编辑器提交生产 SQL 审批。'), 'FORBIDDEN')
      const pending = this.db
        .prepare("SELECT count(*) AS n FROM approvals WHERE state IN ('pending','approved')")
        .get()!
      if (Number(pending.n) >= 100)
        throw new AppError(tr('待处理的申请已满，请先清理审批列表。'), 'FORBIDDEN')
      const now = Date.now()
      const target = [
        targetLabel(profile),
        profile.host ? profile.host + ':' + profile.port : profile.database,
        profile.user,
      ]
        .filter(Boolean)
        .join(' · ')
      this.db
        .prepare(
          `INSERT INTO approvals (id,requester,target,source,sql,parameters,digest,created,expires,state)
        VALUES (?,?,?,?,?,?,?,?,?,'pending')`,
        )
        .run(
          randomUUID(),
          user,
          target,
          sourceId(profile.id),
          args.sql,
          JSON.stringify(args.parameters?.map((v) => v.name) ?? []),
          digest,
          now,
          now + 86400000,
        )
    }
    throw new AppError(
      tr('生产 SQL 已提交审批，未执行。获批后请在 24 小时内按原内容重新执行。'),
      'APPROVAL_PENDING',
    )
  }
}
