import { tr } from '../../shared/i18n'
import { inLanguage } from '../locale'
import { timingSafeEqual, createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as secureServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { pipeline } from 'node:stream/promises'
import { readFileSync, createReadStream } from 'node:fs'
import { join, extname } from 'node:path'
import { MAX_BYTES } from '../../shared/model'
import { AppError, type Spawn } from '../bridge'
import { Service } from '../service'
import { Team } from './team/team'
import { ReportBook } from './reports'
import { pageTransactions, sourceVersions } from './webTransactions'

interface Config {
  directory?: import('../connections/directory').ConnectionDirectory
  root: string
  spawn: Spawn
  port?: number
  users?: Record<string, string>
  admins?: string[]
  identity?: import('./identity').Identity
  publicShares?: boolean
  hosts?: string[]
  listen?: string
  origin?: string
  tls?: { key: Buffer; cert: Buffer }
  ui?: string
  token?: string
}
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}
function digest(token: string) {
  return createHash('sha256').update(token).digest()
}
export async function startWeb(config: Config) {
  const token = config.token || randomBytes(32).toString('base64url')
  const identity = config.identity
  const isTeam = !!config.users || !!identity
  if (identity && (!config.tls || !config.origin?.startsWith('https://')))
    throw Error(tr('企业登录需启用 HTTPS 并配置 DBSAIL_ORIGIN。'))
  if (!isTeam && config.admins?.length) throw Error(tr('团队管理员或身份映射未匹配有效的账号。'))
  const accounts = Object.entries(config.users ?? (identity ? {} : { local: token }))
  if (
    (!accounts.length && !identity?.names.length) ||
    new Set(accounts.map(([, t]) => t)).size !== accounts.length ||
    accounts.some(
      ([name, t]) =>
        !/^[\p{L}\d_-]{1,40}$/u.test(name) || typeof t !== 'string' || !/^[a-zA-Z0-9_-]{32,256}$/.test(t),
    )
  )
    throw new Error(tr('请给每位用户设置唯一的用户名和至少 32 位的随机访问密钥'))
  const byToken = accounts.map(([name, t]) => ({ name, hash: digest(t) }))
  const host = config.listen || '127.0.0.1'
  if (config.directory && (isTeam || host !== '127.0.0.1' || config.origin || config.token || config.ui))
    throw Error(tr('桌面连接只能共享给本机浏览器。'))
  if (host !== '127.0.0.1' && (!isTeam || !config.tls || !config.origin?.startsWith('https://')))
    throw new Error(tr('非本机访问需配置团队密钥、HTTPS 证书和完整访问地址'))
  if (config.origin && new URL(config.origin).origin !== config.origin)
    throw new Error(tr('访问地址应为完整来源，不含路径'))
  const ui = config.ui || join(typeof __dirname === 'string' ? __dirname : join(process.cwd(), 'dist'), 'ui')
  const services = new Map<string, { service: Service; last: number; downloadKey: string }>()
  const team = isTeam
    ? new Team(config.root, config.users ?? {}, config.admins ?? [], identity?.names ?? [], (event) => {
        if ('source' in event) {
          for (const { service } of services.values())
            service.sourceChanged(event.source, event.changedPolicy)
        } else {
          if (event.reset) identity?.revoke(event.user)
          if (!team?.enabled(event.user) || team.membership(event.user).role === 'viewer')
            reports.revokeAll(event.user)
          const id = digest(event.user).toString('hex').slice(0, 24)
          const old = services.get(id)
          if (old) {
            services.delete(id)
            void old.service.close()
          }
        }
      })
    : undefined
  const reports = new ReportBook(
    join(config.root, isTeam ? 'team' : config.directory ? 'linked' : 'local'),
    !isTeam || !!config.publicShares,
  )
  const idle = setInterval(() => {
    reports.expire()
    identity?.expire()
    for (const [key, s] of services) {
      if (Date.now() - s.last > 4 * 3600000) {
        s.service.close()
        services.delete(key)
      }
    }
  }, 60_000)
  idle.unref()
  let origin = ''
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (code: number, data: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    const fail = (code: number, error: string) => send(code, { ok: false, error })
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    )
    if (
      !origin ||
      req.headers.host !== new URL(origin).host ||
      (req.headers.origin && req.headers.origin !== origin)
    )
      return fail(403, tr('请求来源不匹配'))
    const url = (req.url ?? '/').split('?')[0]
    if (url.startsWith('/auth/')) {
      if (identity && team) return identity.route(url, req, res, origin, (name) => team.enabled(name))
      if (req.method === 'GET' && url === '/auth/options') return send(200, { ldap: false, oidc: false })
      return fail(404, tr('无此资源'))
    }
    if (req.method === 'GET' && /^\/download\/[a-f0-9-]{36}$/.test(url)) {
      const token = url.slice('/download/'.length)
      const cookie = /(?:^|;\s*)dbsail_file=([a-f0-9]{24})\.([a-f0-9]{64})(?:;|$)/.exec(
        req.headers.cookie || '',
      )
      const owner = cookie && services.get(cookie[1])
      if (!owner || !timingSafeEqual(digest(cookie[2]), digest(owner.downloadKey)))
        return fail(403, tr('下载凭据无效'))
      const file = owner.service.takeDownload(token)
      if (!file) return fail(404, tr('下载已完成或文件已过期，请重新导出'))
      try {
        res.setHeader(
          'Set-Cookie',
          'dbsail_file=; Path=' +
            url +
            '; HttpOnly; SameSite=Strict; Max-Age=0' +
            (config.tls ? '; Secure' : ''),
        )
        res.setHeader('Content-Type', 'application/octet-stream')
        res.setHeader('Content-Length', String(file.bytes))
        const name = encodeURIComponent(file.name).replace(
          /['()*]/g,
          (c) => '%' + c.charCodeAt(0).toString(16),
        )
        res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + name)
        await pipeline(createReadStream(file.path), res)
      } finally {
        await file.dispose().catch(() => {})
      }
      return
    }
    if (req.method === 'GET') {
      const name = url === '/' ? 'index.html' : url.slice(1)
      if (name !== 'index.html' && !/^assets\/[a-zA-Z0-9_.-]+$/.test(name)) return fail(404, tr('无此资源'))
      const type = mime[extname(name)]
      if (!type) return fail(404, tr('无此资源'))
      try {
        const file = readFileSync(join(ui, name))
        res.writeHead(200, { 'Content-Type': type })
        res.end(file)
      } catch {
        fail(404, tr('无此资源'))
      }
      return
    }
    const mimeType = req.headers['content-type']?.split(';')[0]
    const shared = url === '/shared' && mimeType === 'application/json'
    const restore = url === '/restore' && mimeType === 'application/octet-stream'
    if (req.method !== 'POST' || (!restore && !shared && (url !== '/api' || mimeType !== 'application/json')))
      return fail(405, tr('无效请求'))
    const auth = req.headers.authorization ?? ''
    const key = digest(auth.startsWith('Bearer ') ? auth.slice(7) : '')
    const actor =
      byToken.find((e) => timingSafeEqual(e.hash, key))?.name ?? team?.fromKey(key) ?? identity?.resolve(key)
    const who = actor && (!team || team.enabled(actor)) ? { name: actor } : undefined
    if (shared) {
      let text = ''
      for await (const chunk of req) {
        text += chunk.toString('utf8')
        if (text.length > 512) return fail(413, tr('无效请求'))
      }
      let token
      try {
        token = JSON.parse(text)?.token
      } catch {
        return fail(400, tr('无效请求'))
      }
      try {
        const view =
          typeof token === 'string' &&
          reports.open(token, !!who, team ? (name) => team.enabled(name) : undefined)
        if (!view) return fail(404, tr('分享已撤销或过期。'))
        return send(200, { ok: true, data: view })
      } catch (e) {
        if (e instanceof AppError && e.code === 'AUTH') return fail(401, e.message)
        throw e
      }
    }
    if (!who) return fail(401, tr('请输入有效的访问密钥'))
    const id = digest(who.name).toString('hex').slice(0, 24)
    if (!services.has(id)) {
      const service = new Service({
        mode: isTeam ? 'team' : 'local',
        user: who.name,
        root: join(config.root, config.directory ? 'linked' : 'users', id),
        shared: join(config.root, 'shared'),
        allowedHosts: config.hosts,
        spawn: config.spawn,
        directory: config.directory,
        team,
        reports,
      })
      services.set(id, { service, last: Date.now(), downloadKey: randomBytes(32).toString('hex') })
      team?.audit.event(who.name, 'login')
    }
    const s = services.get(id)!
    if (restore) {
      s.last = Date.now()
      let profile: unknown
      try {
        profile = JSON.parse(decodeURIComponent(String(req.headers['x-dbsail-profile'])))
      } catch {
        return fail(400, tr('恢复连接配置无效。'))
      }
      const length = Number(req.headers['content-length'])
      if (!Number.isSafeInteger(length) || length < 512 || length > 2 * 1024 * 1024 * 1024)
        return fail(413, tr('备份文件无效或超过 2 GiB。'))
      const result = await s.service.restoreUpload({ profile }, req)
      team?.audit.event(who.name, 'restore', result.ok ? 'ok' : 'error')
      return send(200, result)
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BYTES * 2) return fail(413, tr('请求超过 48 MB，请拆分后重试'))
      chunks.push(chunk)
    }
    let packet
    try {
      packet = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return fail(400, tr('请求内容无效'))
    }
    if (!packet || typeof packet !== 'object') return fail(400, tr('请求内容无效'))
    const page = pageTransactions.safeParse(packet.transactions)
    if (!page.success) return fail(400, tr('事务状态格式无效'))
    if (packet.method !== 'syncProfiles') s.last = Date.now()
    if (packet.method === 'logout') {
      team?.audit.event(who.name, 'logout')
      identity?.logout(key)
      const shared = s.service.closePage(page.data)
      if (shared) await shared
      else {
        services.delete(id)
        await s.service.close()
      }
      return send(200, { ok: true })
    }
    const versions = sourceVersions.safeParse(packet.versions)
    if (!versions.success) return fail(400, tr('请求内容无效'))
    const result = await s.service.request(packet.method, packet.payload, page.data, versions.data)
    if (['exportTable', 'mongoExport', 'indexExport', 'backup'].includes(packet.method) && result.ok) {
      const token = (result.data as { token?: string } | null)?.token
      if (token)
        res.setHeader(
          'Set-Cookie',
          'dbsail_file=' +
            id +
            '.' +
            s.downloadKey +
            '; Path=/download/' +
            token +
            '; HttpOnly; SameSite=Strict; Max-Age=600' +
            (config.tls ? '; Secure' : ''),
        )
    }
    send(200, result)
  }
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    void inLanguage(req.headers['x-dbsail-language'], () =>
      handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: tr('工作区请求失败，请检查服务端目录和连接状态') }))
      }),
    )
  }
  const server = config.tls ? secureServer(config.tls, handler) : createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port ?? 0, host, resolve)
  }).catch((error) => {
    clearInterval(idle)
    team?.close()
    reports.close()
    throw error
  })
  origin =
    config.origin ||
    (config.tls ? 'https' : 'http') + '://' + host + ':' + (server.address() as AddressInfo).port
  let shutdown: Promise<void> | undefined
  return {
    url: origin + '/' + (isTeam ? '' : '#' + token),
    origin,
    activity: () => {
      const result = { connected: 0, transactions: 0, busy: false }
      for (const { service } of services.values()) {
        const activity = service.activity()
        result.connected += activity.connected
        result.transactions += activity.transactions
        result.busy ||= activity.busy
      }
      return result
    },
    close: () => {
      if (shutdown) return shutdown
      origin = ''
      identity?.close()
      clearInterval(idle)
      const closing = Array.from(services.values(), (s) => s.service.close())
      services.clear()
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      shutdown = Promise.all([...closing, stopped])
        .then(() => {})
        .finally(() => {
          team?.close()
          reports.close()
        })
      return shutdown
    },
  }
}
