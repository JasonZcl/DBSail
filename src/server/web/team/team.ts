import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AccountUpdate,
  Member,
  Membership,
  PublishedSource,
  TeamOverview,
  TeamRole,
} from '../../../shared/workspace'
import { tr } from '../../../shared/i18n'
import { isFileEngine, type Profile, type Params } from '../../../shared/model'
import type { Saved } from '../../store'
import { AppError } from '../../bridge'
import { Reviews } from './approval'
import { Audit } from './audit'

export const deny = (message = tr('当前角色无权执行此操作。')): never => {
  throw new AppError(message, 'FORBIDDEN')
}
const digest = (key: string) => createHash('sha256').update(key).digest('hex')
const serverAddress = (p: Profile) => p.host.toLowerCase() + ':' + p.port
export type AccessChange = { user: string; reset: boolean } | { source: string; changedPolicy: Set<string> }
export class Team {
  readonly audit: Audit
  readonly reviews: Reviews
  readonly managed: boolean
  private db: DatabaseSync
  private admins: Set<string>
  private current = new Set<string>()
  private sources = new Map<string, PublishedSource>()
  private productionServers = new Set<string>()
  private closed = false
  constructor(
    root: string,
    users: Record<string, string>,
    admins: string[],
    external: string[],
    private changed: (event: AccessChange) => void,
  ) {
    this.admins = new Set(admins)
    this.managed = !!admins.length
    const members = new Set([...Object.keys(users), ...external])
    if (admins.some((n) => !members.has(n)) || [...members].some((n) => !/^[\p{L}\d_-]{1,40}$/u.test(n)))
      throw Error(tr('团队管理员或身份映射未匹配有效的账号。'))
    const dir = join(root, 'team')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(dir, 'workspace.sqlite'))
    try {
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS members(name TEXT PRIMARY KEY,role TEXT NOT NULL,enabled INTEGER NOT NULL,kind TEXT NOT NULL,hash TEXT UNIQUE);
        CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS policies(name TEXT PRIMARY KEY);
      `)
      if (!this.managed && this.db.prepare("SELECT 1 FROM policies WHERE name='managed'").get())
        throw Error(tr('此工作区已启用团队权限，请配置 DBSAIL_ADMINS。'))
      if (this.managed) this.db.exec("INSERT OR IGNORE INTO policies(name) VALUES ('managed')")
      for (const name of members) {
        const kind = Object.hasOwn(users, name) ? 'file' : 'identity'
        const previous = this.db.prepare('SELECT kind FROM members WHERE name=?').get(name)
        if (previous?.kind === 'generated') throw Error(tr('账号已存在，不能覆盖。'))
        this.db
          .prepare(
            "INSERT INTO members(name,role,enabled,kind) VALUES(?,'member',1,?) ON CONFLICT(name) DO UPDATE SET kind=excluded.kind",
          )
          .run(name, kind)
      }
      this.current = members
      for (const row of this.db.prepare('SELECT data FROM sources').all()) {
        const item = JSON.parse(String(row.data)) as PublishedSource
        this.sources.set(item.id, item)
      }
      this.refreshPolicy()
      this.reviews = new Reviews(this.db)
      this.reviews.recheckAccess(
        (name) => this.enabled(name),
        (name) => this.enabled(name) && this.canReview(name),
      )
      this.audit = new Audit(this.db)
    } catch (e) {
      this.db.close()
      throw e
    }
  }
  close() {
    if (!this.closed) this.db.close()
    this.closed = true
  }
  private member(name: string): Member | undefined {
    const row = this.db.prepare('SELECT role,enabled,kind FROM members WHERE name=?').get(name)
    if (!row || (!this.current.has(name) && row.kind !== 'generated')) return
    const locked = this.admins.has(name)
    return {
      name,
      role: locked ? 'admin' : (row.role as TeamRole),
      enabled: locked || !!row.enabled,
      kind: row.kind as Member['kind'],
      protected: locked,
    }
  }
  enabled(name: string) {
    return !this.closed && !!this.member(name)?.enabled
  }
  fromKey(hash: Buffer) {
    if (this.closed) return
    return this.db
      .prepare("SELECT name FROM members WHERE hash=? AND kind='generated' AND enabled=1")
      .get(hash.toString('hex'))?.name as string | undefined
  }
  membership(user: string): Membership {
    const member = this.member(user)
    if (!member?.enabled) return deny()
    return { role: member.role, managed: this.managed }
  }
  admin(user: string) {
    if (this.membership(user).role !== 'admin') deny()
  }
  canReview(user: string) {
    return ['admin', 'reviewer'].includes(this.membership(user).role)
  }
  overview(user: string): TeamOverview {
    const membership = this.membership(user)
    const admin = membership.role === 'admin'
    return {
      membership,
      members: admin
        ? this.db
            .prepare('SELECT name FROM members ORDER BY name')
            .all()
            .flatMap((r) => this.member(String(r.name)) ?? [])
        : [],
      sources: admin ? [...this.sources.values()] : [],
      approvals: this.reviews.list(user, this.canReview(user)),
    }
  }
  account(user: string, a: AccountUpdate) {
    this.admin(user)
    const name = a.name
    const member = this.member(name)
    if (a.action === 'create') {
      if (this.db.prepare('SELECT 1 FROM members WHERE name=?').get(name))
        return deny(tr('账号已存在，不能覆盖。'))
      const key = randomBytes(32).toString('base64url')
      this.db
        .prepare("INSERT INTO members(name,role,enabled,kind,hash) VALUES(?,?,1,'generated',?)")
        .run(name, a.role, digest(key))
      return { key }
    }
    if (!member || member.protected || name === user) return deny(tr('无法修改本人或部署管理员。'))
    let key: string | undefined
    if (a.action === 'rotate') {
      if (member.kind !== 'generated') return deny(tr('请在原身份来源轮换此账号的凭据。'))
      key = randomBytes(32).toString('base64url')
      this.db.prepare('UPDATE members SET hash=? WHERE name=?').run(digest(key), name)
    } else if (a.action === 'role')
      this.db.prepare('UPDATE members SET role=? WHERE name=?').run(a.role, name)
    else this.db.prepare('UPDATE members SET enabled=? WHERE name=?').run(Number(a.action === 'enable'), name)
    this.reviews.revoke(name)
    this.changed({ user: name, reset: a.action !== 'role' })
    return { key }
  }
  private accessible(user: string, s: PublishedSource) {
    return !s.audience.length || s.audience.includes(user) || s.owner === user
  }
  private assigned(user: string, personal: Saved[]) {
    const { role, managed } = this.membership(user)
    const records = personal.filter((x) => !managed || role === 'admin' || isFileEngine(x.profile.engine))
    if (managed)
      for (const s of this.sources.values()) {
        if (!this.accessible(user, s)) continue
        const profile = { ...s.profile, managed: 'team' as const, user: s.useLogin ? user : s.profile.user }
        records.push({ profile })
      }
    return records
  }
  policyPeers(user: string, personal: Saved[], changed: Set<string>) {
    return this.assigned(user, personal).filter(
      ({ profile: p }) => p.env !== 'prod' && !isFileEngine(p.engine) && changed.has(serverAddress(p)),
    )
  }
  visible(user: string, personal: Saved[]) {
    const viewer = this.membership(user).role === 'viewer'
    return this.assigned(user, personal).map((r) => {
      const profile = { ...r.profile }
      if (viewer) profile.readOnly = true
      if (!isFileEngine(profile.engine) && this.productionServers.has(serverAddress(profile)))
        profile.env = 'prod'
      return { ...r, profile }
    })
  }
  private refreshPolicy() {
    const previous = this.productionServers
    this.productionServers = new Set(
      [...this.sources.values()].filter((s) => s.profile.env === 'prod').map((s) => serverAddress(s.profile)),
    )
    const changed = new Set([...previous, ...this.productionServers])
    for (const key of previous) if (this.productionServers.has(key)) changed.delete(key)
    return changed
  }
  private sourceUpdated(source: string) {
    this.reviews.revokeSource(source)
    this.changed({ source, changedPolicy: this.refreshPolicy() })
  }
  revision(id: string) {
    return this.sources.get(id)?.updated
  }
  publish(user: string, p: Profile, a: Params<'teamPublish'>) {
    this.admin(user)
    if (p.demo || p.ssh || p.managed || isFileEngine(p.engine) || p.file || p.id !== a.source)
      deny(tr('只能发布本人保存的直连服务器数据源。'))
    const prior = [...this.sources.values()].find((s) => s.owner === user && s.source === p.id)
    if (prior?.updated !== a.updated) deny(tr('共享配置已更新，请刷新后重试。'))
    if (!prior && this.sources.size >= 200) deny(tr('共享数据源已达上限。'))
    if (a.audience.some((name) => !this.member(name))) deny(tr('请检查数据源授权名单。'))
    const id = prior?.id ?? 'team-' + randomUUID()
    const profile: Profile = { ...p, id, group: p.group || 'Team', pinned: false }
    delete profile.hasPassword
    delete profile.remembered
    const updated = Math.max(Date.now(), (prior?.updated ?? 0) + 1)
    const item: PublishedSource = {
      id,
      profile,
      owner: user,
      source: p.id,
      audience: [...new Set(a.audience)],
      useLogin: a.useLogin,
      updated,
    }
    this.db.prepare('INSERT OR REPLACE INTO sources(id,data) VALUES(?,?)').run(id, JSON.stringify(item))
    this.sources.set(id, item)
    this.sourceUpdated(id)
  }
  revoke(user: string, a: Params<'teamRevoke'>) {
    this.admin(user)
    if (this.sources.get(a.id)?.updated !== a.updated) deny(tr('共享配置已更新，请刷新后重试。'))
    this.db.prepare('DELETE FROM sources WHERE id=?').run(a.id)
    this.sources.delete(a.id)
    this.sourceUpdated(a.id)
  }
}
