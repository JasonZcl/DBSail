import { objectScope, scopeOf } from '../shared/sql/statements'
import { metricPrefix } from '../shared/explore/metrics'
import { tr } from '../shared/i18n'
import { containsCredentials } from '../shared/sql/queryPrivacy'
import { productionTarget } from '../shared/connections/production'
import { randomUUID, createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { release } from 'node:os'
import {
  databaseKey,
  targetId,
  liveTarget,
  resolveTarget,
  sourceId,
  storedTarget,
  targetLabel,
} from '../shared/connections/connectionScope'
import { mergeLegacy } from './connections/legacy'
import { ConnectionDirectory } from './connections/directory'
import type { CatalogRead, CatalogReply } from './catalog/viewUsage'
import { CatalogReaders } from './catalog/catalogReaders'
import { unpackConnections, profileKey } from '../shared/connections/portable'
import { indexName } from './drivers/explore/searchQuery'
import { validateMongoProfile } from './connections/mongoProfile'
import { validRedisDatabase } from '../shared/explore/redis'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import { join, isAbsolute, basename, dirname } from 'node:path'
import {
  blankProfile,
  engineNames,
  canSwitchDatabase,
  isMysql,
  isNonSql,
  isFileEngine,
  hasSchemas,
  isSearch,
  queryOnly,
  DEMO_ID,
  VERSION,
  type Profile,
  type Credentials,
  type Info,
  type Method,
  type ResponsePacket,
  type Params,
  supportsViewUsage,
  type QueryReply,
  type HistoryEntry,
  type Catalog,
  type Table,
  type MatchSummary,
  type TaskProgress,
} from '../shared/model'
import { matchPlan } from '../shared/data/match'
import { dumps, dumpIssue, hasNativeDump } from '../shared/data/backup'
import type { Probe } from './drivers/base'
import { runNativeDump, validateClient, clientName, type ChooseDump } from './data/nativeDump'
import { FileStore, MAX_FILE_BYTES, restoreCopy, writeExport, type SavePath } from './data/files'
import { ImportJobs } from './data/importJobs'
import { BulkJobs, ensureRunning, readBatches, cursorBatches } from './data/bulk'
import { AppError, Bridge, type Spawn } from './bridge'
import { Store, type Saved, type Vault } from './store'
import { validate } from './validation'
import { WebTransactions, type PageTransactions } from './web/webTransactions'
import { seedDemo } from './demo'
import type { Team } from './web/team/team'
import { enforce } from './web/team/policy'
import { ReportBook } from './web/reports'

export interface Options {
  mode: Info['mode']
  user: string
  root: string
  shared: string
  vault?: Vault
  spawn: Spawn
  allowedHosts?: string[]
  directory?: ConnectionDirectory
  team?: Team
  reports?: ReportBook
  saveFile?: SavePath
  chooseDump?: ChooseDump
}

export class Service {
  private bulk = new BulkJobs()
  private imports = new ImportJobs(this.bulk)
  private files: FileStore
  private readonly sessionId = randomUUID()
  private sessions = new Map<string, Bridge>()
  private browsers = new CatalogReaders()
  private browsing = new Set<string>()
  private opening = new Map<string, Promise<unknown>>()
  private transactions = new WebTransactions()
  private readonly directory: ConnectionDirectory
  private detach: () => void
  private manual = new Set<string>()
  private personalReports?: ReportBook
  private get reports() {
    return this.opts.reports ?? (this.personalReports ??= new ReportBook(this.opts.root, false))
  }
  private get versions() {
    return this.directory.versions
  }
  private get passwords() {
    return this.directory.passwords
  }
  private get sshSecrets() {
    return this.directory.sshSecrets
  }
  private get personal() {
    return this.directory.store.profiles
  }
  private get records() {
    const { team, user } = this.opts
    return team ? team.visible(user, this.personal) : this.personal
  }
  sourceChanged(id: string, changedPolicy: Set<string>) {
    void this.directory.invalidate(id)
    // A production label also protects other connections to the same server.
    // Retire any client whose previous access policy is no longer current.
    const { team, user } = this.opts
    if (!changedPolicy.size || !team) return
    try {
      for (const { profile } of team.policyPeers(user, this.personal, changedPolicy)) {
        if (profile.id !== id) {
          team.reviews.revokeSource(profile.id)
          void this.directory.invalidate(profile.id)
        }
      }
    } catch {
      // A corrupt profile file must not prevent revocation in other services.
      for (const key of [...this.versions.keys()]) void this.directory.invalidate(key)
    }
  }
  mergeBrowser(legacy: Store) {
    const directory = this.localDirectory()
    const report = mergeLegacy(legacy, directory.store, (input) => this.normalize(input))
    if (report.added) directory.notify()
    return report
  }
  localDirectory() {
    this.assertOpen()
    if (this.opts.mode !== 'desktop') throw Error(tr('非法来源'))
    return this.directory
  }
  private idle(id: string) {
    return (
      ![...this.browsing, ...this.configuring, ...this.manual].some((k) => sourceId(k) === id) &&
      !this.family(id).some((k) => this.bulk.busy(k) || this.sessions.get(k)?.busy)
    )
  }
  activity() {
    return {
      connected: this.sessions.size,
      transactions: this.manual.size,
      busy: !!(
        this.configuring.size ||
        this.browsing.size ||
        this.pending.size ||
        this.restoring ||
        [...this.sessions].some(([k, s]) => s.busy || this.bulk.busy(k))
      ),
    }
  }
  private sourceVersion(id: string) {
    let current = this.versions.get(id)
    if (!current) {
      current = randomUUID()
      this.versions.set(id, current)
    }
    return current
  }
  private workers = new Set<Bridge>()
  private dumping = new Map<string, { abort: AbortController; done: Promise<unknown> }>()
  private configuring = new Set<string>()
  private assertOpen() {
    if (this.disposed) throw new Error(tr('工作区已经关闭'))
  }
  private createWorker(engine: Profile['engine'], onClose: () => void, source?: string) {
    this.assertOpen()
    const spawn = source && engine === 'duckdb' ? () => this.directory.ducks.open(source) : this.opts.spawn
    const bridge = new Bridge(spawn, engine, onClose)
    this.workers.add(bridge)
    void bridge.exited.then(() => this.workers.delete(bridge))
    return bridge
  }
  private pending = new Set<Bridge>()
  private store: Store
  private demo: Profile
  private opts: Options
  private databaseRoot: string
  private disposed = false
  private restoring = false
  constructor(opts: Options) {
    this.opts = opts
    this.store = new Store(opts.root, opts.shared, opts.user)
    this.files = new FileStore(opts.root, opts.saveFile)
    this.databaseRoot = join(opts.root, 'databases')
    mkdirSync(this.databaseRoot, { recursive: true, mode: 0o700 })
    this.demo = {
      ...blankProfile('sqlite'),
      id: DEMO_ID,
      name: 'Sail Demo',
      demo: true,
      env: 'local',
      file: join(opts.root, 'sail-demo.db'),
      database: 'sail-demo',
      user: '',
      color: '#0ca681',
    }
    seedDemo(this.demo.file)
    if (opts.directory && opts.mode !== 'local') throw Error(tr('非法来源'))
    this.directory = opts.directory ?? new ConnectionDirectory(this.store, opts.spawn, opts.vault)
    this.detach = this.directory.attach({
      store: this.store,
      idle: (id) => this.idle(id),
      disconnect: (id) => this.closeSessions(id),
    })
  }
  private public(p: Profile, secret?: string) {
    return {
      ...p,
      file: this.opts.mode === 'desktop' ? p.file : basename(p.file),
      ...(this.opts.directory && p.ssh
        ? { ssh: undefined, managed: 'desktop' as const, managedSSH: p.ssh.auth }
        : {}),
      remembered: !!secret,
      hasPassword: !!secret || this.passwords.has(p.id),
    }
  }
  private saved(id: string): Saved {
    if (id === DEMO_ID) return { profile: this.demoProfile() }
    const root = sourceId(id)
    const record = this.records.find((x) => x.profile.id === root)
    const profile = record && resolveTarget(record.profile, id)
    if (!record || !profile) throw new AppError(tr('找不到这个连接，请刷新连接列表'))
    // The default entry has a single live key, including when restored from a draft.
    // A stale explicit key must not create a second session for that target.
    if (id !== root && liveTarget(record.profile, id) !== id)
      throw new AppError(tr('该目标已是默认库和架构，请重新选择查询目标。'), 'DISCONNECTED', id)
    return { ...record, profile }
  }
  private demoProfile() {
    return this.opts.team?.membership(this.opts.user).role === 'viewer'
      ? { ...this.demo, readOnly: true }
      : this.demo
  }
  private init(): Info {
    const { mode, user, root } = this.opts
    const vault = this.directory.vault
    return {
      mode,
      user,
      canSavePassword: vault?.available() ?? false,
      linked: !!this.opts.directory,
      membership: this.opts.team?.membership(user),
      publicShares: this.opts.reports?.publicShares,
      revision: this.directory.revision,
      sessionId: this.sessionId,
      version: VERSION,
      ...(mode === 'desktop' && {
        desktop: {
          system:
            process.platform === 'win32'
              ? 'Windows'
              : process.platform === 'darwin'
                ? 'macOS (Darwin)'
                : process.platform,
          release: release(),
          arch: process.arch,
          electron: process.versions.electron ?? '',
          node: process.versions.node,
        },
      }),
      namespace: createHash('sha256').update(root).digest('hex').slice(0, 12),
      profiles: [
        this.public(this.demoProfile()),
        ...this.records.map((x) => this.public(x.profile, x.secret)),
      ],
    }
  }
  private sameTunnel(a: Profile, b: Profile) {
    return (
      a.ssh?.host === b.ssh?.host &&
      a.ssh?.port === b.ssh?.port &&
      a.ssh?.user === b.ssh?.user &&
      a.ssh?.fingerprint === b.ssh?.fingerprint &&
      a.ssh?.auth === b.ssh?.auth &&
      a.ssh?.keyFile === b.ssh?.keyFile
    )
  }
  private sshCredential(p: Profile, value?: string) {
    if (!p.ssh || p.ssh.auth === 'agent') return
    if (value !== undefined) return value
    if (p.id && this.sameTunnel(this.saved(p.id).profile, p)) return this.sshSecrets.get(sourceId(p.id))
  }
  private checkHost(p: Profile) {
    if (isSearch(p.engine) || p.engine === 'neo4j' || p.engine === 'questdb' || p.engine === 'prometheus') {
      if (!isIP(p.host) && !/^[a-z0-9_][a-z0-9_.-]*$/i.test(p.host))
        throw new Error(tr('请填写主机名或 IP 地址，不要粘贴 URL。'))
      if (isSearch(p.engine)) {
        indexName(p.database, true)
        if (p.user.includes(':')) throw new Error(tr('HTTP 用户名不能包含冒号。'))
      }
      if (p.engine === 'prometheus') {
        if (p.ssh) throw Error(tr('Prometheus 当前仅支持 HTTP 或 HTTPS 直连。'))
        if (p.user.includes(':')) throw Error(tr('HTTP 用户名不能包含冒号。'))
        p.database = metricPrefix(p.database) || '/'
      }
      if (p.engine === 'neo4j') {
        if (p.ssh) throw new Error(tr('Neo4j 当前仅支持 Bolt 直连。'))
        if (!/^[\p{L}\p{N}_.-]{1,128}$/u.test(p.database)) throw new Error(tr('请填写单个 Neo4j 数据库名。'))
      }
    }
    if (p.engine === 'firebird') {
      if (p.ssh || p.tls || p.ca) throw Error(tr('Firebird 使用原生传输加密，请使用直连。'))
      if (!isIP(p.host) && !/^[a-z0-9_][a-z0-9_.-]*$/i.test(p.host))
        throw Error(tr('请填写主机名或 IP 地址，不要粘贴 URL。'))
      if (
        !p.database ||
        /[\x00-\x1f]/.test(p.database) ||
        (/^[^\/\\:]+:/.test(p.database) && !/^[a-z]:[\/\\]/i.test(p.database)) ||
        /^[\\/]{2}/.test(p.database)
      )
        throw Error(tr('请输入 Firebird 服务器上的数据库别名或文件路径。'))
    }
    if (p.engine === 'mongodb') validateMongoProfile(p)
    if (p.engine === 'redis') {
      if (p.ssh) throw new Error(tr('Redis 当前仅支持直连。'))
      if (!validRedisDatabase(p.database)) throw new Error(tr('Redis 数据库编号必须是非负整数，例如 0。'))
    }
    if (p.engine === 'oracle') {
      // Only accept individual fields. Never pass a user-supplied Oracle Net
      // descriptor, alias, proxy or configuration URL to the driver.
      if (!isIP(p.host) && !/^[a-z0-9_][a-z0-9_.-]*$/i.test(p.host))
        throw new Error(tr('请填写 Oracle 主机名或 IP 地址，不要粘贴连接串。'))
      if (!/^[a-z0-9_$#.-]+$/i.test(p.database)) throw new Error(tr('请输入 Oracle 服务名，例如 FREEPDB1。'))
      if (p.ssh) throw new Error(tr('当前 Oracle 驱动仅支持直连。'))
    }
    if (p.ssh) {
      const ssh = p.ssh
      if (
        this.opts.mode !== 'desktop' &&
        (!this.opts.directory || !p.id || !this.sameTunnel(this.saved(p.id).profile, p))
      )
        throw new Error(tr('仅桌面版支持 SSH 隧道。'))
      if (!ssh.host || /[\/\\\s\0]/.test(ssh.host) || !ssh.port || !ssh.user.trim())
        throw new Error(tr('请填写 SSH 地址、端口和用户名。'))
      if (!/^SHA256:[a-zA-Z0-9+/]{43}$/.test(ssh.fingerprint))
        throw new Error(tr('请填写经核对的 SSH 主机指纹，格式为 SHA256 加冒号和 43 位 Base64。'))
      if (ssh.auth === 'key' && (!ssh.keyFile || !isAbsolute(ssh.keyFile)))
        throw new Error(tr('请选择 SSH 私钥文件。'))
    }
    if (
      !p.host ||
      /[\/\\\s\0]/.test(p.host) ||
      !p.port ||
      (!p.user.trim() && p.engine !== 'mongodb' && p.engine !== 'prometheus' && !isSearch(p.engine))
    )
      throw new Error(tr('请填写主机、端口和用户名'))
    if (this.opts.mode === 'team' && !this.opts.allowedHosts?.includes(p.host + ':' + p.port))
      throw new Error(tr('此数据库地址不在团队服务器的允许列表内'))
    if (p.serverKey && !/^-----BEGIN (RSA )?PUBLIC KEY-----/.test(p.serverKey))
      throw new Error(tr('请填写 PEM 格式的服务器公钥'))
    if (p.ca && !p.ca.startsWith('-----BEGIN CERTIFICATE-----'))
      throw new Error(tr('请填写 PEM 格式的 CA 证书'))
  }
  private databasePath(file: string, engine: 'sqlite' | 'duckdb') {
    if (this.opts.mode === 'desktop') {
      if (!isAbsolute(file)) throw new Error(tr('请指定 {0} 文件的完整路径', engineNames[engine]))
    } else {
      const duck = engine === 'duckdb'
      const valid = duck ? /\.(?:duckdb|ddb)$/i : /\.(?:db|sqlite|sqlite3|db3)$/i
      if (!/^[\p{L}\p{N} _.-]+$/u.test(file) || /^[. ]/.test(file) || !valid.test(file))
        throw new Error(tr('浏览器版请填写工作区内的文件名，例如 project.') + (duck ? 'duckdb' : 'db'))
      file = join(this.databaseRoot, file)
      if (
        existsSync(file) &&
        (lstatSync(file).isSymbolicLink() || dirname(realpathSync(file)) !== realpathSync(this.databaseRoot))
      )
        throw new Error(tr('不能连接外部文件'))
    }
    return file
  }
  private databaseFile(file: string, engine: 'sqlite' | 'duckdb', create: boolean) {
    file = this.databasePath(file, engine)
    if (create) {
      if (engine === 'duckdb') {
        if (existsSync(file)) throw new Error(tr('同名文件已存在，请改用其他文件名。'))
        return file
      }
      try {
        closeSync(openSync(file, 'wx', 0o600))
      } catch {
        throw new Error(tr('无法创建文件，请确认路径可写，且同名文件不存在。'))
      }
    }
    if (!existsSync(file) || !lstatSync(file).isFile())
      throw new Error(tr('找不到数据库文件，请选择已有文件或新建数据库'))
    if (realpathSync(file) === realpathSync(this.demo.file)) throw new Error(tr('请直接使用内置的示例连接'))
    return file
  }
  private pairedFile(p: Profile) {
    if (!existsSync(p.file) || !lstatSync(p.file).isFile())
      throw Error(tr('找不到数据库文件，请选择已有文件或新建数据库'))
    return p.file
  }
  private duckFile(profile: Profile) {
    if (this.opts.directory && profile.id && this.saved(profile.id).profile.file === profile.file)
      return this.pairedFile(profile)
    const file = this.databaseFile(this.public(profile).file, 'duckdb', false)
    if (file !== profile.file) throw new Error(tr('工作区路径已更改，请重新选择 DuckDB 文件'))
    return file
  }
  private normalize(input: Credentials, test = false) {
    const p = { ...input.profile }
    if (p.id === DEMO_ID) throw new Error(tr('示例连接不能更改'))
    const previous = p.id ? this.saved(p.id).profile : undefined
    if (this.opts.directory && (p.ssh || previous?.ssh)) throw Error(tr('请在桌面端管理 SSH 连接。'))
    p.host = p.host.trim()
    p.database = p.database.trim()
    p.schema = p.schema.trim()
    if (isSearch(p.engine)) {
      p.database ||= '*'
      if (input.password && !p.user.trim()) throw new Error(tr('使用密码时请填写用户名。'))
    }
    if (p.engine === 'questdb' || p.engine === 'neo4j') p.database ||= blankProfile(p.engine).database
    if (p.engine === 'mongodb') {
      p.authDatabase = p.authDatabase?.trim() || 'admin'
      if (!p.database && test) p.database = 'test'
      if (input.password && !p.user) throw new Error(tr('使用 MongoDB 密码时请填写用户名。'))
    } else delete p.authDatabase
    if (p.engine === 'redis') {
      p.database ||= '0'
      p.user ||= 'default'
    }
    if (isFileEngine(p.engine)) {
      if (p.ssh) throw new Error(engineNames[p.engine] + tr(' 不支持 SSH 隧道。'))
      if (input.create && p.readOnly) throw new Error(tr('无法以只读方式新建数据库'))
      if (!p.file.trim()) throw new Error(tr('请选择数据库文件'))
      if (this.opts.directory && previous && isFileEngine(previous.engine)) {
        if (input.create || previous.engine !== p.engine || basename(previous.file) !== p.file)
          throw Error(tr('请在桌面端更换数据库文件。'))
        p.file = this.pairedFile(previous)
      } else p.file = this.databaseFile(p.file.trim(), p.engine, !!input.create && !test)
      p.database = basename(p.file)
      p.host = ''
      p.port = 0
      p.user = ''
      p.schema = p.engine === 'duckdb' && !input.create && p.schema ? p.schema : 'main'
      p.tls = false
      p.ca = ''
      p.serverKey = ''
    } else {
      this.checkHost(p)
      p.file = ''
      if (queryOnly(p.engine)) p.readOnly = true
      if (hasSchemas(p.engine)) {
        p.database ||= blankProfile(p.engine).database
        if (!test) {
          if (!p.database) throw new Error(tr('请先选择要连接的数据库'))
          p.schema ||= p.engine === 'oracle' ? p.user.toUpperCase() : blankProfile(p.engine).schema
        }
      } else {
        p.schema = ''
        if (p.engine === 'clickhouse') p.database ||= 'default'
        if (!test && !p.database) throw new Error(tr('请填写要连接的数据库名，或使用测试连接获取数据库列表'))
      }
    }
    p.name = p.name.trim() || (p.engine === 'prometheus' ? 'Prometheus · ' + p.host : p.database) || p.host
    return p
  }
  private organize(args: Params<'organize'>) {
    const all = this.personal
    const saved = all.find((x) => x.profile.id === args.id)
    if (!saved) throw new Error(tr('只能整理已保存的连接。'))
    if (args.group !== undefined) saved.profile.group = args.group
    if (args.pinned !== undefined) saved.profile.pinned = args.pinned
    this.directory.store.put(all)
    this.directory.notify()
    return this.public(saved.profile, saved.secret)
  }
  private importProfiles(file: string) {
    const all = this.personal
    const names = new Set([this.demo.name, ...all.map((x) => x.profile.name)].map(profileKey))
    const added: Profile[] = []
    for (const item of unpackConnections(file)) {
      if (names.has(profileKey(item.name))) continue
      // Reuse the same endpoint and team allow-list checks as a manual save.
      const profile = this.normalize({ profile: { ...blankProfile(item.engine), ...item } })
      profile.id = randomUUID()
      added.push(profile)
    }
    if (!added.length) throw new Error(tr('连接均已存在，未覆盖原有配置。'))
    this.directory.store.put([...all, ...added.map((profile) => ({ profile }))])
    this.directory.notify()
    return added.map((p) => this.public(p))
  }
  private async password(p: Profile, provided?: string) {
    if (isFileEngine(p.engine)) return ''
    if (provided !== undefined) return provided
    if (!p.id) return ''
    const saved = this.saved(p.id)
    const orig = saved.profile
    // A stored password must never follow an edited destination.
    if (
      !this.sameTunnel(orig, p) ||
      orig.engine !== p.engine ||
      orig.authDatabase !== p.authDatabase ||
      (p.engine === 'oracle' && orig.database !== p.database) ||
      orig.host !== p.host ||
      orig.user !== p.user ||
      orig.port !== p.port ||
      orig.tls !== p.tls ||
      orig.ca !== p.ca ||
      orig.serverKey !== p.serverKey
    )
      return ''
    const owner = sourceId(p.id)
    if (this.passwords.has(owner)) return this.passwords.get(owner)!
    if (saved.secret && this.directory.vault?.available()) {
      try {
        return await this.directory.vault.decrypt(saved.secret)
      } catch {
        throw new AppError(tr('无法解密已保存的密码，请重新输入'), 'PASSWORD')
      }
    }
    return ''
  }
  private async sibling(args: Params<'sibling'>) {
    const { profile: current, secret } = this.saved(args.id)
    if (
      isSearch(current.engine) ||
      current.engine === 'questdb' ||
      current.engine === 'firebird' ||
      current.engine === 'prometheus'
    )
      throw new Error(tr('请在连接设置中调整范围。'))
    if (isFileEngine(current.engine)) throw new Error(tr('本地文件请使用新建连接。'))
    this.get(args.id)
    if (this.sessions.size >= 16) throw new Error(tr('最多同时打开 16 个连接，请先断开不用的连接'))
    if (current.engine === 'oracle' && args.database !== current.database)
      throw new Error(tr('连接其他 Oracle 服务请新建连接。'))
    const schema = hasSchemas(current.engine) ? args.schema : ''
    if (hasSchemas(current.engine) && !schema) throw new Error(tr('请选择目标架构。'))
    if (args.database === current.database && (!hasSchemas(current.engine) || schema === current.schema))
      throw new Error(tr('所选目标就是当前连接。'))
    // Legacy clients can still ask for a sibling, but the endpoint and
    // credentials belong to one saved source for every switchable engine.
    const id = targetId(current, args.database, schema)
    const target = resolveTarget(this.public(current, secret), id)
    if (!target) throw new Error(tr('请选择目标数据库'))
    await this.browseCatalog({
      id: current.id,
      database: target.database,
      schema: target.schema || undefined,
      auto: true,
    })
    this.assertOpen()
    this.get(current.id)
    return target
  }
  private async save(input: Credentials) {
    if (input.profile.id && this.sessions.get(input.profile.id)?.busy)
      throw new Error(tr('该连接正在运行查询'))
    const p = this.normalize(input)
    const sshSecret = this.sshCredential(p, input.sshSecret)
    const pwd = await this.password(p, input.password)
    if (p.engine === 'duckdb' && input.create) await this.temporaryWorker(p, '', 'createDuckFile')
    p.id ||= randomUUID()
    let secret: string | undefined
    if (pwd && input.remember && this.directory.vault?.available())
      secret = await this.directory.vault.encrypt(pwd)
    this.assertOpen()
    const entries = this.personal
    const index = entries.findIndex((x) => x.profile.id === p.id)
    if (index >= 0) {
      const old = entries[index].profile
      this.directory.pin(old, p)
      // Opaque identity for drafts. Two paths may have the same browser-visible
      // basename, and a changed endpoint must never inherit a runnable draft.
      if (
        old.engine !== p.engine ||
        old.host !== p.host ||
        old.port !== p.port ||
        old.file !== p.file ||
        old.user !== p.user ||
        old.env !== p.env ||
        old.authDatabase !== p.authDatabase ||
        old.tls !== p.tls ||
        old.ca !== p.ca ||
        (old.serverKey ?? '') !== (p.serverKey ?? '') ||
        !this.sameTunnel(old, p) ||
        (p.engine === 'oracle' && old.database !== p.database) ||
        (!canSwitchDatabase(p.engine) && (old.database !== p.database || old.schema !== p.schema))
      )
        p.binding = randomUUID()
      else if (old.binding) p.binding = old.binding
      entries[index] = { profile: p, secret }
    } else entries.push({ profile: p, secret })
    if (index >= 0) this.opts.team?.reviews.revokeSource(p.id)
    this.directory.store.put(entries)
    await this.directory.invalidate(p.id)
    if (sshSecret !== undefined) this.sshSecrets.set(p.id, sshSecret)
    if (pwd && !secret) this.passwords.set(p.id, pwd)
    return this.public(p, secret)
  }
  private async test(args: Credentials) {
    if (this.pending.size >= 3) throw new Error(tr('请等待其他连接测试完成'))
    const profile = this.normalize(args, true)
    // A new process cannot acquire a DuckDB file already open for writing.
    const current =
      this.sessions.get(profile.id) ??
      this.family(profile.id)
        .map((k) => this.sessions.get(k))
        .find((b) => b?.engine === 'duckdb')
    if (
      profile.engine === 'duckdb' &&
      current?.engine === 'duckdb' &&
      this.saved(profile.id).profile.file === profile.file
    ) {
      const probe = await current.request<Probe>('probe', {})
      if (!probe.schemas.includes(profile.schema)) throw new Error(tr('找不到架构 ') + profile.schema)
      return probe
    }
    const password = await this.password(profile, args.password)
    return this.temporaryWorker(profile, password, 'test', this.sshCredential(profile, args.sshSecret))
  }
  private async temporaryWorker(
    profile: Profile,
    password: string,
    method: 'test' | 'createDuckFile',
    sshSecret?: string,
  ) {
    if (this.pending.size >= 3) throw new Error(tr('请等待其他连接测试完成'))
    let worker: Bridge
    worker = this.createWorker(profile.engine, () => this.pending.delete(worker))
    this.pending.add(worker)
    try {
      return await worker.request(method, {}, { profile, password, sshSecret }, profile.ssh ? 35000 : 20000)
    } finally {
      worker.close()
      if (profile.engine === 'duckdb') await worker.exited
    }
  }
  private family(id: string) {
    return [id, ...Array.from(this.sessions.keys()).filter((key) => key !== id && sourceId(key) === id)]
  }
  private async closeSessions(id: string) {
    this.browsers.close(id)
    const pending: Promise<void>[] = []
    for (const key of this.family(id)) {
      const session = this.sessions.get(key)
      session?.close()
      if (session?.engine === 'duckdb') pending.push(session.exited)
    }
    if (pending.length) await Promise.all(pending)
  }
  private sessionWorker(engine: Profile['engine'], owner: string) {
    const worker: Bridge = this.createWorker(
      engine,
      () => {
        this.browsers.forget(worker)
        for (const [key, current] of this.sessions) {
          if (current !== worker) continue
          this.sessions.delete(key)
          this.transactions.clear(key)
          this.manual.delete(key)
        }
      },
      owner,
    )
    return worker
  }
  // Only serialize acquiring a worker for the same database. Expanding
  // another database must not block a query or a transaction.
  private async acquireTarget<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.opening.get(key)
    const task = previous ? previous.then(run, run) : run()
    this.opening.set(key, task)
    try {
      return await task
    } finally {
      if (this.opening.get(key) === task) this.opening.delete(key)
    }
  }
  private async browseCatalog(args: CatalogRead) {
    const { id, database } = args
    const source = this.saved(id).profile
    if (
      !canSwitchDatabase(source.engine) ||
      (args.schema && !hasSchemas(source.engine)) ||
      (args.search && isNonSql(source.engine))
    )
      throw new Error(tr('请选择目标数据库'))
    if (source.engine === 'duckdb') {
      if (database !== source.database) throw Error(tr('本地文件请使用新建连接。'))
      this.duckFile(source)
    }
    if (source.engine === 'oracle' && database !== source.database)
      throw new Error(tr('连接其他 Oracle 服务请新建连接。'))
    if (!isFileEngine(source.engine)) this.checkHost({ ...source, database, schema: args.schema ?? '' })
    const key = databaseKey(id, database)
    if (this.browsing.has(key) || this.browsing.size >= 4) throw new Error(tr('请等待其他连接测试完成'))
    this.browsing.add(key)
    try {
      return await this.acquireTarget(key, () => this.readDirectory(key, source, args))
    } finally {
      this.browsing.delete(key)
    }
  }
  private async readDirectory(key: string, source: Profile, args: CatalogRead) {
    this.assertOpen()
    const { id, database } = args
    const live = this.family(id).filter((key) => this.sessions.has(key))
    if (!live.length) throw new AppError(tr('连接已断开，请重新连接'), 'DISCONNECTED')
    for (const session of live) {
      const worker = this.sessions.get(session)
      if (
        !worker ||
        worker.busy ||
        this.bulk.busy(session) ||
        (!isMysql(source.engine) && this.saved(session).profile.database !== database)
      )
        continue
      try {
        const result = await worker.request<CatalogReply | null>('pgBrowse', args)
        if (result) return result
      } catch (error) {
        if (error instanceof AppError && error.code === 'DISCONNECTED')
          throw new AppError(error.message, error.code, session)
        throw error
      }
    }
    const profile = { ...source, database, schema: '' }
    if (!isFileEngine(profile.engine)) this.checkHost(profile)
    // An idle metadata session may have expired on the server. Only the
    // catalog read on that unused connection is safe to repeat.
    let idle = this.browsers.take(key)
    for (;;) {
      const worker = idle ?? this.sessionWorker(source.engine, id)
      try {
        const config = idle
          ? undefined
          : { profile, password: await this.password(source), sshSecret: this.sshCredential(source) }
        this.assertOpen()
        const result = await worker.request<CatalogReply>(
          idle ? 'pgBrowse' : 'openCatalog',
          args,
          config,
          profile.ssh ? 45000 : 30000,
        )
        this.assertOpen()
        if (source.engine === 'duckdb') {
          worker.close()
          await worker.exited
        } else this.browsers.park(key, worker)
        return result
      } catch (e) {
        worker.close()
        if (!idle || !(e instanceof AppError) || e.code !== 'DISCONNECTED') throw e
        this.assertOpen()
        idle = undefined
      }
    }
  }
  private async connect(id: string, password?: string, secret?: string): Promise<Catalog> {
    const p = this.saved(id).profile
    if (canSwitchDatabase(p.engine) && !this.sessions.has(id)) {
      return this.acquireTarget(databaseKey(id, p.database), () => this.openSession(p, password, secret))
    }
    return this.openSession(p, password, secret)
  }
  private async openSession(p: Profile, password?: string, secret?: string, reuse = true): Promise<Catalog> {
    this.assertOpen()
    const id = p.id
    if (!isFileEngine(p.engine)) this.checkHost(p)
    else if (p.engine === 'duckdb') this.duckFile(p)
    else if (this.opts.directory) this.pairedFile(p)
    const existing = this.sessions.get(id)
    if (existing && password === undefined && secret === undefined)
      return existing.request<Catalog>('catalog', {})
    if (existing?.busy) throw new Error(tr('该连接正在使用中'))
    if (existing) existing.close()
    if (existing?.engine === 'duckdb') await existing.exited
    const sshSecret = this.sshCredential(p, secret)
    if (p.ssh?.auth === 'password' && !sshSecret) throw new AppError(tr('请输入 SSH 密码'), 'SSH_PASSWORD')
    const pw = await this.password(p, password)
    if (this.sessions.size >= 16) throw new Error(tr('最多同时打开 16 个连接，请先断开不用的连接'))
    const owner = sourceId(id)
    const reader =
      reuse && canSwitchDatabase(p.engine) && password === undefined && secret === undefined
        ? this.browsers.take(databaseKey(id, p.database))
        : undefined
    const bridge = reader ?? this.sessionWorker(p.engine, owner)
    this.sessions.set(id, bridge)
    try {
      const data = await bridge.request<Catalog>(
        reader ? 'activateTarget' : 'connect',
        reader ? { id, name: p.name, database: p.database, schema: p.schema } : {},
        reader ? undefined : { profile: p, password: pw, sshSecret },
        p.ssh ? 45000 : 30000,
      )
      this.assertOpen()
      if (sshSecret !== undefined) this.sshSecrets.set(owner, sshSecret)
      if (password !== undefined) {
        this.passwords.set(owner, password)
        this.directory.notify()
      }
      return data
    } catch (err) {
      bridge.close()
      if (reader && err instanceof AppError && err.code === 'DISCONNECTED') {
        this.assertOpen()
        return this.openSession(p, password, secret, false)
      }
      if (p.ssh && (err as Error).message.startsWith('SSH')) {
        if (
          p.ssh.auth !== 'agent' &&
          /身份验证失败|私钥解析失败|SSH authentication failed|SSH private key could not be parsed/i.test(
            (err as Error).message,
          )
        )
          throw new AppError((err as Error).message, 'SSH_PASSWORD')
        throw err
      }
      if (
        !isFileEngine(p.engine) &&
        /password|noauth|wrongpass|authentication failed|login failed|ora-01017|access denied|认证失败|口令|密码/.test(
          (err as Error).message.toLowerCase(),
        )
      )
        throw new AppError(tr('数据库身份验证失败，请输入密码或检查用户名'), 'PASSWORD')
      throw err
    }
  }
  private get(id: string) {
    const bridge = this.sessions.get(id)
    if (!bridge) throw new AppError(tr('连接已断开，请重新连接'), 'DISCONNECTED')
    return bridge
  }
  private async execute(args: Params<'execute'>) {
    const profile = this.saved(args.id).profile
    const data = await this.get(args.id).request<QueryReply>(
      'execute',
      args,
      undefined,
      (args.timeout || 60) * 1000,
    )
    if (args.history !== false && !containsCredentials(args.sql, profile.engine)) {
      const list: HistoryEntry[] = data.results.map((r) => ({
        id: randomUUID(),
        profile: storedTarget(profile),
        name: targetLabel(profile),
        time: Date.now(),
        sql: r.sql,
        error: r.error && args.parameters?.length ? tr('参数化语句执行失败') : r.error,
        duration: r.duration,
        count: r.fields.length ? r.rows.length : r.affected,
      }))
      // A history failure must not cause a successful SQL write to be retried.
      try {
        this.store.record(list.reverse())
      } catch {
        /* Non-critical cache. */
      }
    }
    return data
  }
  takeDownload(token: string) {
    return this.files.take(token)
  }
  private async exportDocuments(args: Params<'mongoExport'> | Params<'indexExport'>) {
    const db = this.get(args.id)
    const engine = this.saved(args.id).profile.engine
    const index = 'index' in args
    if (index ? !isSearch(engine) : engine !== 'mongodb')
      throw new Error(index ? tr('请先连接 Elasticsearch 或 OpenSearch') : tr('请先连接 MongoDB'))
    if (db.busy) throw new Error(tr('请等待当前操作完成'))
    return this.bulk.run([args.id], 'export', args.expected, (task) =>
      this.files.create(args.name, 'json', task, (path) =>
        writeExport(
          path,
          args,
          engine,
          task,
          cursorBatches(db, task, () => db.request(index ? 'startIndexRead' : 'startMongoRead', args)),
        ),
      ),
    )
  }
  private async exportTable(args: Params<'exportTable'>) {
    const db = this.get(args.id)
    const engine = this.saved(args.id).profile.engine
    if (db.busy) throw new Error(tr('请等待当前操作完成'))
    const scope =
      engine === 'duckdb' && args.format === 'sql'
        ? scopeOf(await db.request<Table>('describe', { table: args.source.table }))
        : objectScope(this.saved(args.id).profile)
    return this.bulk.run([args.id], 'export', args.expected, (task) =>
      this.files.create(args.name, args.format, task, (path) =>
        writeExport(
          path,
          args,
          engine,
          task,
          readBatches(db, task, args.source.table, args.columns, args.source),
          scope,
        ),
      ),
    )
  }
  async restoreUpload(raw: unknown, upload: AsyncIterable<Buffer>): Promise<ResponsePacket> {
    try {
      if (this.opts.mode === 'desktop' || this.disposed) throw new Error(tr('当前工作区无法上传文件。'))
      const data = validate('restore', raw) as Params<'restore'>
      if (this.opts.team) enforce(this.opts.team, this.opts.user, 'restore', data)
      if (data.source !== undefined) throw new Error(tr('请上传本地备份文件。'))
      const saved = await this.restore(data, upload)
      return { ok: true, data: saved, versions: { [saved.id]: this.sourceVersion(saved.id) } }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : tr('无法恢复备份') }
    }
  }
  private async copyDatabase(engine: 'sqlite' | 'duckdb', source: string, path: string, task?: TaskProgress) {
    this.assertOpen()
    if (task) ensureRunning(task)
    let worker: Bridge
    worker = this.createWorker(engine, () => this.pending.delete(worker))
    this.pending.add(worker)
    try {
      await worker.request(
        'restore',
        { path, maxBytes: MAX_FILE_BYTES },
        { profile: { ...blankProfile(engine), file: source, readOnly: true }, password: '' },
        3600000,
        {
          report: (done, total) => {
            if (!task) return
            task.done = done
            task.total = total
            if (task.phase === 'cancelling') worker.stopBackup()
            else task.phase = done === total ? 'finishing' : 'writing'
          },
        },
      )
    } finally {
      worker.close()
      await worker.exited
    }
    this.assertOpen()
  }
  private async restore(args: Params<'restore'>, upload?: AsyncIterable<Buffer>) {
    const { engine } = args.profile
    if (!isFileEngine(engine) || args.profile.ssh) throw new Error(tr('仅支持恢复本地数据库文件。'))
    if (this.restoring) throw new Error(tr('正在恢复数据库，请稍候'))
    const input =
      upload ??
      (this.opts.mode === 'desktop' && args.source && isAbsolute(args.source) ? args.source : undefined)
    if (!input) throw new Error(tr('请选择本机 ') + engineNames[engine] + tr(' 备份文件。'))
    const file = args.profile.file.trim()
    const dest = this.databasePath(file, engine)
    this.restoring = true
    try {
      await restoreCopy(input, dest, engine, (source, path) => this.copyDatabase(engine, source, path))
      return await this.save({ profile: { ...args.profile, file, schema: 'main' } })
    } finally {
      this.restoring = false
    }
  }
  private async nativeBackup(p: Profile, db: Bridge, stamp: string) {
    const choose = this.opts.chooseDump
    if (!hasNativeDump(p.engine) || this.opts.mode !== 'desktop' || !choose || !this.opts.saveFile)
      throw new Error(tr('此类数据库备份仅支持桌面版。'))
    const problem = dumpIssue(p)
    if (problem) throw new Error(problem)
    const spec = dumps[p.engine]
    const abort = new AbortController()
    const done = this.bulk.run([p.id], 'dump', undefined, async (task) => {
      await db.request('checkDump', {})
      this.assertOpen()
      ensureRunning(task)
      const selected = await choose(clientName(spec.tool))
      if (!selected) return null
      await validateClient(spec.tool, selected)
      this.assertOpen()
      ensureRunning(task)
      let warned = false
      const result = await this.files.create(p.database + '_' + stamp + 'Z', spec.ext, task, async (path) => {
        const password = await this.password(p)
        this.assertOpen()
        warned = await runNativeDump(p, password, selected, path, task, abort.signal)
        return undefined
      })
      if (warned && result) result.notice = tr('备份工具返回了提示，请在隔离库中还原核对后再使用备份。')
      return result
    })
    this.dumping.set(p.id, { abort, done })
    try {
      return await done
    } finally {
      this.dumping.delete(p.id)
    }
  }
  private async backup(id: string) {
    const profile = this.saved(id).profile
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-').replace('T', '_')
    if (profile.engine === 'duckdb') {
      if (this.family(sourceId(id)).some((k) => this.sessions.has(k)) && !profile.readOnly)
        throw new Error(tr('请先断开 DuckDB 写连接再备份。'))
      const source = this.duckFile(profile)
      return this.bulk.run([id], 'backup', undefined, (task) =>
        this.files.create(profile.name + '_' + stamp + 'Z', 'duckdb', task, async (path) => {
          await this.copyDatabase('duckdb', source, path, task)
          return undefined
        }),
      )
    }
    const db = this.get(id)
    if (db.busy) throw new Error(tr('请等待当前操作完成'))
    if (profile.engine !== 'sqlite') return this.nativeBackup(profile, db, stamp)
    return this.bulk.run([id], 'backup', undefined, (task) =>
      this.files.create(profile.name + '_' + stamp + 'Z', 'db', task, async (path) => {
        await db.request('backup', { path, maxBytes: MAX_FILE_BYTES }, undefined, 3600000, {
          report: (done, total) => {
            task.done = done
            task.total = total
            if (task.phase !== 'cancelling' && total > 0 && done === total) task.phase = 'finishing'
          },
        })
        return undefined
      }),
    )
  }
  private async compareRows(args: Params<'compareRows'>) {
    const { source, table, target, destination } = args
    if (source === target && table === destination) throw new Error(tr('请选择两张不同的表'))
    const from = this.get(source),
      to = this.get(target)
    if (from.busy || to.busy) throw new Error(tr('请先等待所选连接完成当前操作'))
    if (this.pending.size >= 3) throw new Error(tr('比对任务较多，请稍后重试'))
    return this.bulk.run([source, target], 'compare', undefined, async (task) => {
      const left = await from.request<Table>('describe', { table })
      const right = await to.request<Table>('describe', { table: destination })
      const plan = matchPlan(left, right)
      const readers = [
        readBatches(from, task, table, plan.fields),
        readBatches(to, task, destination, plan.columns),
      ]
      let i = 0
      const pull = async (done: number) => {
        task.done = done
        ensureRunning(task)
        if (i >= readers.length) return []
        const part = await readers[i].next()
        if (part.done) {
          i++
          return []
        }
        return part.value
      }
      let worker: Bridge
      worker = this.createWorker('sqlite', () => this.pending.delete(worker))
      this.pending.add(worker)
      try {
        const summary = await worker.request<MatchSummary>(
          'compareRows',
          { left, right },
          { profile: blankProfile('sqlite'), password: '' },
          3600000,
          { pull },
        )
        ensureRunning(task)
        task.phase = 'finishing'
        return summary
      } finally {
        worker.close()
        await Promise.all(readers.map((reader) => reader.return(undefined)))
      }
    })
  }
  private async transfer(args: Params<'transfer'>) {
    const from = this.saved(args.source).profile,
      to = this.saved(args.target).profile
    const sameDb = isFileEngine(from.engine)
      ? isFileEngine(to.engine) &&
        realpathSync(from.file) === realpathSync(to.file) &&
        from.schema === to.schema
      : from.ssh?.host === to.ssh?.host &&
        from.ssh?.port === to.ssh?.port &&
        from.host === to.host &&
        from.port === to.port &&
        from.database === to.database &&
        from.schema === to.schema
    if (sameDb && args.table === args.destination) throw new Error(tr('源表和目标表不能相同'))
    const source = this.get(args.source),
      dest = this.get(args.target)
    if (source.busy || dest.busy) throw new Error(tr('请等待所选连接上的操作完成'))
    return this.bulk.run([args.source, args.target], 'transfer', args.expected, async (task) => {
      const stream =
        source === dest
          ? undefined
          : readBatches(
              source,
              task,
              args.table,
              args.mapping.map((p) => p.from),
              args.sourceView,
            )
      const pull = async (done: number) => {
        task.done = done
        ensureRunning(task)
        const chunk = await stream?.next()
        ensureRunning(task)
        if (!chunk || chunk.done) {
          task.phase = 'finishing'
          return []
        }
        if (done + chunk.value.length > args.limit) throw new Error(tr('来源行数超过传输上限'))
        return chunk.value
      }
      try {
        return await dest.request<number>('receive', args, undefined, 3600000, { pull })
      } finally {
        await stream?.return(undefined)
      }
    })
  }
  closePage(page: PageTransactions) {
    const owned = this.transactions.ownedIfShared(page)
    if (!owned) return
    return Promise.all(
      owned.map((id) => {
        const session = this.sessions.get(id)
        session?.close()
        return session?.exited
      }),
    )
  }
  async request(
    method: Method,
    payload?: unknown,
    page?: PageTransactions,
    versions?: Record<string, string>,
  ): Promise<ResponsePacket> {
    let log: ((result: ResponsePacket) => void) | undefined
    const result = await this.dispatch(method, payload, page, versions, (fn) => {
      log = fn
    })
    // Audit storage failures cannot turn completed writes into apparent SQL failures.
    try {
      log?.(result)
    } catch {
      console.error('DBSail: audit record unavailable')
    }
    return result
  }
  private async dispatch(
    method: Method,
    payload: unknown,
    page: PageTransactions,
    versions: Record<string, string> | undefined,
    audit: (record: ((result: ResponsePacket) => void) | undefined) => void,
  ): Promise<ResponsePacket> {
    try {
      this.assertOpen()
      const args = validate(method, payload)
      const a = args as {
        id?: string
        profile?: Profile
        source?: string
        target?: string
        action?: string
        confirmedTarget?: string
        table?: string
        destination?: string
        object?: string
        resume?: string
        password?: string
        sshSecret?: string
      }
      // Testing a DuckDB profile may reuse its active worker and transaction.
      const usesProfile = method === 'save' || (method === 'test' && a.profile?.engine === 'duckdb')
      const id = usesProfile ? a.profile?.id : method === 'resetDemo' ? DEMO_ID : a?.id
      const usesPair = method === 'transfer' || method === 'compareRows'
      const web = this.opts.mode !== 'desktop'
      const { team, user } = this.opts
      let policyTarget: Profile | undefined
      if (team) {
        const key = usesPair ? a.target : id
        if (
          key &&
          ![
            'saveScript',
            'deleteScript',
            'deleteTemplate',
            'saveTemplate',
            'teamReview',
            'teamRevoke',
          ].includes(method)
        ) {
          try {
            policyTarget = this.saved(key).profile
          } catch {
            /* The owning route supplies the precise error. */
          }
        }
        audit(team.audit.begin(user, method, args, policyTarget))
        // Writes may never skip policy checks because of an unknown target.
        if (
          !policyTarget &&
          ['execute', 'transfer', 'apply', 'import', 'beginImport', 'importBatch', 'finishImport'].includes(
            method,
          )
        )
          throw new AppError(tr('找不到这个连接，请刷新连接列表'), 'FORBIDDEN')
      }
      // A second page may still label a SQL tab with the previous database
      // after this user changed a saved endpoint in the first page.
      if (versions) {
        for (const [key, version] of Object.entries(versions)) {
          if (this.versions.get(key) !== version) {
            return {
              ok: false,
              code: 'SOURCE_CHANGED',
              connection: key,
              error: tr('此数据源已在其他页面更改或移除。本次操作未执行，请先保存草稿，再刷新页面。'),
            }
          }
        }
      }
      // Paired clients confirm a basename or a desktop-managed SSH destination.
      // Verify the visible target before substituting private worker details.
      const destination = method === 'transfer' ? a.target : id
      if (web && destination && a?.confirmedTarget) {
        const p = this.saved(destination).profile
        if (isFileEngine(p.engine) || (this.opts.directory && p.ssh)) {
          const table = method === 'transfer' ? a.destination : method === 'execute' ? a.object : a.table
          if (a.confirmedTarget !== productionTarget(this.public(p), table))
            throw Error(tr('生产环境目标未确认或已更改，本次未写入。请重新核对连接、数据库和架构。'))
          a.confirmedTarget = productionTarget(p, table)
        }
      }
      const cascade = id && sourceId(id) === id && ['save', 'remove', 'disconnect'].includes(method)
      const affected = cascade ? this.family(id!) : undefined
      if (affected) {
        if ([...this.configuring, ...this.browsing].some((key) => sourceId(key) === id))
          throw new Error(tr('正在连接或保存配置，请稍候'))
        if (
          affected.some((key) => this.bulk.busy(key) || (method === 'save' && this.sessions.get(key)?.busy))
        )
          throw new Error(tr('此连接正在处理数据，请稍候或先停止数据任务'))
      }
      if (web && !['deleteScript', 'saveScript', 'deleteTemplate', 'saveTemplate'].includes(method)) {
        const reconnect = method === 'connect' && a.password === undefined && a.sshSecret === undefined
        for (const key of usesPair ? [a.source, a.target] : (affected ?? [id])) {
          if (!key) continue
          const rejected = this.transactions.check(key, page, reconnect, a?.resume)
          if (rejected) return rejected
        }
      }
      const configuring = (key?: string) =>
        key && (this.configuring.has(key) || this.configuring.has(sourceId(key)))
      if (
        method !== 'cancel' &&
        method !== 'progress' &&
        (configuring(id) || (usesPair && (configuring(a.source) || configuring(a.target))))
      )
        throw new Error(tr('正在连接或保存配置，请稍候'))
      // A concurrent window must not replace the session while credentials
      // are loading, a transaction is changing state or a page is resuming it.
      const reserve =
        id &&
        (method === 'connect' ||
          (method === 'disconnect' && sourceId(id) !== id) ||
          method === 'resetDemo' ||
          method === 'save' ||
          method === 'sibling' ||
          method === 'transaction')
      const beginning = web && id && method === 'transaction' && a.action === 'begin'
      // Register the claim before BEGIN so logout from another page
      // cannot close the connection between BEGIN and its reply.
      const modifying = method === 'save' || method === 'remove'
      const keys = usesPair ? [a.source, a.target] : [method === 'test' ? a.profile?.id : id]
      const release = this.opts.directory || !web ? this.directory.reserve(keys, modifying) : undefined
      let claimed = false
      try {
        if (beginning) {
          this.transactions.claim(id, page)
          claimed = true
        }
        if (reserve) this.configuring.add(id)
        if (team) enforce(team, user, method, args, policyTarget)
        const data = await this.route(method, args, id)
        if (id && method === 'transaction') {
          if (data === true) this.manual.add(id)
          else this.manual.delete(id)
        }
        const result: ResponsePacket = { ok: true, data }
        if (['init', 'importProfiles', 'save', 'sibling', 'restore'].includes(method)) {
          const profiles =
            method === 'init'
              ? (data as Info).profiles
              : method === 'importProfiles'
                ? (data as Profile[])
                : [data as Profile]
          result.versions = Object.fromEntries(
            profiles
              .filter((p) => !p.demo)
              .map((p) => {
                const root = sourceId(p.id)
                return [root, this.sourceVersion(root)]
              }),
          )
        }
        if (
          web &&
          id &&
          ['connect', 'transaction', 'disconnect', 'resetDemo', 'save', 'remove'].includes(method)
        ) {
          if (method === 'transaction' && data === false) this.transactions.clear(id)
          else if (
            method === 'connect' &&
            a.resume &&
            (data as Catalog).transaction &&
            this.sessions.has(id)
          ) {
            this.transactions.claim(id, page, true)
          }
          return { ...result, ...this.transactions.state(id) }
        }
        return result
      } catch (error) {
        if (claimed && id) this.transactions.clear(id)
        throw error
      } finally {
        release?.()
        if (reserve) this.configuring.delete(id)
      }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : tr('请求未完成'),
        code: (error as AppError)?.code,
        ...(error instanceof AppError && error.changeIndex !== undefined
          ? { changeIndex: error.changeIndex }
          : {}),
        ...(error instanceof AppError && error.connection ? { connection: error.connection } : {}),
      }
    }
  }
  private async route(method: Method, a: any, reservedId?: string): Promise<unknown> {
    const owner = this.opts.mode === 'desktop' ? 'desktop' : this.opts.user
    switch (method) {
      case 'reports':
        return this.reports.list(owner)
      case 'saveReport':
        return this.reports.save(owner, a)
      case 'removeReport':
        return this.reports.remove(owner, a)
      case 'shareReport':
        if (!this.opts.reports || (this.opts.mode !== 'team' && a.membersOnly))
          throw Error(tr('请在浏览器工作区生成分享链接。'))
        return this.reports.share(owner, a)
      case 'revokeShare':
        return this.reports.revoke(owner, a.id)
    }
    if (method.startsWith('team')) {
      const { team, user } = this.opts
      if (!team) throw new AppError(tr('当前角色无权执行此操作。'), 'FORBIDDEN')
      switch (method) {
        case 'teamOverview':
          return team.overview(user)
        case 'teamAudit':
          return team.audit.list(a)
        case 'teamAccount':
          return team.account(user, a)
        case 'teamPublish': {
          const p = this.saved(a.source).profile
          this.checkHost(p)
          return team.publish(user, p, a)
        }
        case 'teamRevoke':
          return team.revoke(user, a)
        case 'teamReview':
          return team.reviews.decide(user, team.canReview(user), a)
      }
    }
    if (method === 'progress') return this.bulk.status(a.id)
    if (method === 'importBatch' || method === 'finishImport') return this.imports.send(a)
    if (method === 'abortImport') return this.imports.stop(a.id, a.token)
    if (method === 'cancel' && this.bulk.cancel(a.id, a.taskId)) {
      const info = this.bulk.status(a.id)
      if (info?.kind === 'import' && info.phase === 'cancelling') return this.imports.stop(a.id)
      if (info?.kind === 'backup' && info.phase === 'cancelling') this.sessions.get(a.id)?.stopBackup()
      if (info?.kind === 'dump' && info.phase === 'cancelling') this.dumping.get(a.id)?.abort.abort()
      return
    }
    if (reservedId && this.bulk.busy(reservedId))
      throw new Error(tr('此连接正在处理数据，请稍候或先停止数据任务'))
    switch (method) {
      case 'init':
        return this.init()
      case 'syncProfiles': {
        const revision = this.directory.revision
        // An idle or signed-out browser can get a new Service while the
        // desktop directory and all connection versions remain unchanged.
        if (revision === a.revision && (!a.sessionId || a.sessionId === this.sessionId)) return { revision }
        const profiles = this.init().profiles
        const versions = Object.fromEntries(
          profiles.filter((p) => !p.demo).map((p) => [p.id, this.sourceVersion(p.id)]),
        )
        return {
          revision,
          profiles,
          versions,
          sessionId: this.sessionId,
          membership: this.opts.team?.membership(this.opts.user),
        }
      }
      case 'beginImport':
        return this.imports.begin(this.get(a.id), a)
      case 'organize':
        return this.organize(a)
      case 'importProfiles':
        return this.importProfiles(a.file)
      case 'save':
        return this.save(a)
      case 'pgBrowse':
        return this.browseCatalog(a)
      case 'searchObjects': {
        const result = await this.browseCatalog({ ...a, matchesOnly: true })
        if (!result.matches) throw Error(tr('对象不存在，请刷新数据库结构'))
        return result.matches
      }
      case 'viewUsage': {
        const p = this.saved(a.id).profile
        if (!supportsViewUsage(p.engine)) throw Error(tr('不支持的操作'))
        if (p.engine === 'sqlite') return this.get(a.id).request(method, a)
        const result = await this.browseCatalog({
          id: sourceId(a.id),
          database: p.database,
          schema: hasSchemas(p.engine) ? p.schema : undefined,
          viewTarget: a.table,
          trace: a.trace,
          schemas: a.schemas,
        })
        if (!result.views) throw Error(tr('对象不存在，请刷新数据库结构'))
        return result.views
      }
      case 'sibling':
        return this.sibling(a)
      case 'test':
        return this.test(a)
      case 'remove':
        if (a.id === DEMO_ID) throw new Error(tr('示例连接不能删除'))
        if (this.opts.directory && this.saved(a.id).profile.ssh) throw Error(tr('请在桌面端管理 SSH 连接。'))
        if (this.opts.team) {
          this.saved(a.id)
          this.opts.team.reviews.revokeSource(a.id)
        }
        this.directory.store.put(this.personal.filter((x) => x.profile.id !== a.id))
        await this.directory.invalidate(a.id)
        return
      case 'connect':
        return this.connect(a.id, a.password, a.sshSecret)
      case 'disconnect': {
        const session = this.sessions.get(a.id)
        const root = sourceId(a.id)
        if (root !== a.id && session) {
          if (this.bulk.busy(a.id) || session.busy) throw new Error(tr('当前连接正在执行操作，请稍候'))
          // Releasing an individual target must never end a transaction.
          // Hold the reservation until the worker has confirmed that it is idle.
          await session.request('canRelease', {})
        }
        await this.closeSessions(a.id)
        if (root !== a.id && !this.family(root).some((key) => this.sessions.has(key)))
          this.browsers.close(root)
        return
      }
      case 'resetDemo':
        if (this.sessions.get(DEMO_ID)?.busy) throw new Error(tr('示例库正在运行查询'))
        const current = this.sessions.get(DEMO_ID)
        current?.close()
        await current?.exited
        this.assertOpen()
        seedDemo(this.demo.file, true)
        return this.connect(DEMO_ID)
      case 'execute':
        return this.execute(a)
      case 'cancel':
        return this.sessions.get(a.id)?.cancel()
      case 'restore':
        return this.restore(a)
      case 'backup':
        return this.backup(a.id)
      case 'indexExport':
      case 'mongoExport':
        return this.exportDocuments(a)
      case 'exportTable':
        return this.exportTable(a)
      case 'compareRows':
        return this.compareRows(a)
      case 'transfer':
        return this.transfer(a)
      case 'templates':
        return this.store.templates()
      case 'saveTemplate':
        return this.store.saveTemplate(a)
      case 'deleteTemplate':
        return this.store.deleteTemplate(a)
      case 'library':
        return this.store.library()
      case 'saveScript':
        return this.store.saveScript(a)
      case 'deleteScript':
        return this.store.deleteScript(a)
      case 'history':
        return this.store.history()
      case 'removeHistory':
        return this.store.removeHistory(a.ids)
      case 'clearHistory':
        return this.store.clearHistory()
      case 'reviewRows':
      case 'apply':
      case 'import':
      case 'catalog':
      case 'findValue':
      case 'metricLabels':
      case 'metricQuery':
      case 'graphQuery':
      case 'indexSearch':
      case 'indexSchema':
      case 'mongoCount':
      case 'mongoFind':
      case 'mongoIndexes':
      case 'redisScan':
      case 'redisRead':
      case 'ddl':
      case 'transaction':
      case 'browse':
        return this.get(a.id).request(method, a, undefined, method === 'import' ? 180000 : 60000)
      default:
        throw new Error(tr('不支持的操作'))
    }
  }
  close() {
    this.disposed = true
    this.imports.close()
    const active = [...this.workers]
    for (const bridge of active) bridge.close()
    this.detach()
    this.personalReports?.close()
    this.personalReports = undefined
    if (!this.opts.directory) this.directory.clear()
    const dumps = Array.from(this.dumping.values(), (job) => {
      job.abort.abort()
      return job.done.catch(() => {})
    })
    return Promise.all([this.files.close(), ...active.map((bridge) => bridge.exited), ...dumps])
  }
}
