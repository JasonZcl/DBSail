import { randomBytes, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Client } from 'ldapts'
import * as oidc from 'openid-client'
import { z } from 'zod'
import { tr } from '../../shared/i18n'

const name = z.string().regex(/^[\p{L}\d_-]{1,40}$/u)
const text = z.string().min(1).max(2048)
const providers = z
  .object({
    oidc: z
      .object({
        issuer: text,
        clientId: text,
        secretFile: text,
        auth: z.enum(['basic', 'post']).default('basic'),
        subjects: z.record(text, name),
      })
      .strict()
      .optional(),
    ldap: z
      .object({
        url: text,
        caFile: text.optional(),
        accounts: z.record(name, text),
      })
      .strict()
      .optional(),
  })
  .strict()
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const random = () => randomBytes(32).toString('base64url')
const callback = '/auth/callback'
const flowCookie = '__Host-dbsail-oidc'
const ticketCookie = '__Host-dbsail-ticket'
const cookie = (key: string, value: string, age: number) =>
  key + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + age
function getCookie(req: IncomingMessage, key: string) {
  const match = (req.headers.cookie ?? '')
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(key + '='))
  return match?.slice(key.length + 1) ?? ''
}
interface Flow {
  state: string
  verifier: string
  nonce: string
  expires: number
}
type Session = { name: string; expires: number }

export function loadIdentity(path: string) {
  const invalid = () => Error(tr('企业身份配置无效，请检查 HTTPS、映射和凭据文件。'))
  try {
    const config = providers.parse(JSON.parse(readFileSync(path, 'utf8')))
    const { ldap, oidc: provider } = config
    if (!provider && !ldap) throw invalid()
    if (provider) {
      const u = new URL(provider.issuer)
      if (
        u.protocol !== 'https:' ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        !Object.keys(provider.subjects).length
      )
        throw invalid()
    }
    if (ldap) {
      const u = new URL(ldap.url)
      if (
        u.protocol !== 'ldaps:' ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        !u.hostname ||
        !['', '/'].includes(u.pathname) ||
        !Object.keys(ldap.accounts).length
      )
        throw invalid()
    }
    const file = (p: string) => readFileSync(resolve(dirname(path), p))
    const secret = provider ? file(provider.secretFile).toString('utf8').trim() : ''
    if (provider && !secret) throw invalid()
    return new Identity(config, secret, ldap?.caFile ? file(ldap.caFile) : undefined)
  } catch {
    throw invalid()
  }
}

// LDAP binds use an explicit account-to-DN map. OIDC uses the issuer's
// immutable subject, never a display name, email address or client-supplied role.
export class Identity {
  private flows = new Map<string, Flow>()
  private sessions = new Map<string, Session>()
  private tickets = new Map<string, Session>()
  private attempts = new Map<string, { count: number; expires: number }>()
  private discovery?: Promise<oidc.Configuration>
  private closed = false
  readonly names: string[]
  readonly options: { ldap: boolean; oidc: boolean }
  constructor(
    private readonly config: z.infer<typeof providers>,
    private secret: string,
    private ca?: Buffer,
  ) {
    this.names = [
      ...new Set([
        ...Object.keys(config.ldap?.accounts ?? {}),
        ...Object.values(config.oidc?.subjects ?? {}),
      ]),
    ]
    this.options = { ldap: !!config.ldap, oidc: !!config.oidc }
  }
  resolve(key: Buffer) {
    const session = this.sessions.get(key.toString('hex'))
    if (session && session.expires > Date.now()) return session.name
  }
  logout(key: Buffer) {
    this.sessions.delete(key.toString('hex'))
  }
  revoke(user: string) {
    for (const map of [this.sessions, this.tickets])
      for (const [key, t] of map) if (t.name === user) map.delete(key)
  }
  close() {
    this.closed = true
    this.sessions.clear()
    this.flows.clear()
    this.tickets.clear()
    this.attempts.clear()
  }
  expire() {
    const now = Date.now()
    for (const map of [this.flows, this.sessions, this.tickets, this.attempts])
      for (const [key, t] of map) if (t.expires <= now) map.delete(key)
  }
  private client() {
    const p = this.config.oidc!
    return (this.discovery ??= oidc
      .discovery(
        new URL(p.issuer),
        p.clientId,
        this.secret,
        p.auth === 'post' ? oidc.ClientSecretPost(this.secret) : oidc.ClientSecretBasic(this.secret),
        { timeout: 10 },
      )
      .then((config) => {
        config.timeout = 10
        oidc.enableNonRepudiationChecks(config)
        return config
      })
      .catch((error) => {
        this.discovery = undefined
        throw error
      }))
  }
  private async start(origin: string, res: ServerResponse) {
    const config = await this.client()
    const key = random()
    const flow = {
      state: oidc.randomState(),
      verifier: oidc.randomPKCECodeVerifier(),
      nonce: oidc.randomNonce(),
      expires: Date.now() + 300000,
    }
    const destination = oidc.buildAuthorizationUrl(config, {
      redirect_uri: origin + callback,
      scope: 'openid',
      response_type: 'code',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier),
      code_challenge_method: 'S256',
    })
    if (destination.protocol !== 'https:' || this.flows.size >= 512 || this.closed) throw Error()
    this.flows.set(hash(key), flow)
    res.writeHead(303, { Location: destination.href, 'Set-Cookie': cookie(flowCookie, key, 300) })
    res.end()
  }
  private async finish(
    origin: string,
    req: IncomingMessage,
    res: ServerResponse,
    enabled: (name: string) => boolean,
  ) {
    const key = hash(getCookie(req, flowCookie))
    const flow = this.flows.get(key)
    this.flows.delete(key)
    const url = new URL(origin + (req.url ?? ''))
    if (
      !flow ||
      flow.expires <= Date.now() ||
      url.origin !== origin ||
      url.pathname !== callback ||
      url.searchParams.get('state') !== flow.state
    )
      throw Error()
    const tokens = await oidc.authorizationCodeGrant(await this.client(), url, {
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      pkceCodeVerifier: flow.verifier,
      idTokenExpected: true,
    })
    const sub = tokens.claims()?.sub
    const subjects = this.config.oidc!.subjects
    if (!sub || !Object.hasOwn(subjects, sub) || !enabled(subjects[sub]) || this.closed) throw Error()
    const ticket = random()
    this.tickets.set(hash(ticket), { name: subjects[sub], expires: Date.now() + 60000 })
    // One-use HTTP-only handoff. Neither the provider tokens nor the DBSail
    // session key are put into a URL.
    res.writeHead(303, {
      Location: '/?signed=1',
      'Set-Cookie': [cookie(flowCookie, '', 0), cookie(ticketCookie, ticket, 60)],
    })
    res.end()
  }
  private async bind(req: IncomingMessage, enabled: (name: string) => boolean) {
    const p = this.config.ldap!
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (length > 16384) throw Error()
      chunks.push(chunk)
    }
    const input = z
      .object({ name, password: z.string().min(1).max(4096) })
      .strict()
      .parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    if (!Object.hasOwn(p.accounts, input.name) || !enabled(input.name)) throw Error()
    const client = new Client({
      url: p.url,
      connectTimeout: 5000,
      timeout: 8000,
      tlsOptions: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        ca: this.ca,
        servername: new URL(p.url).hostname,
      },
    })
    try {
      await client.bind(p.accounts[input.name], input.password)
      return input.name
    } finally {
      await client.unbind().catch(() => {})
    }
  }
  async route(
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
    origin: string,
    enabled: (name: string) => boolean,
  ) {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    this.expire()
    if (req.method === 'GET' && path === '/auth/options') return send(200, this.options)
    const start = path === '/auth/oidc' && req.method === 'GET' && this.config.oidc
    const finish = path === callback && req.method === 'GET' && this.config.oidc
    try {
      if (finish) return await this.finish(origin, req, res, enabled)
      const post =
        req.method === 'POST' &&
        req.headers.origin === origin &&
        req.headers['content-type']?.split(';')[0] === 'application/json'
      const ldap = post && path === '/auth/ldap' && this.config.ldap
      const complete = post && path === '/auth/complete' && this.config.oidc
      if (!start && !complete && !ldap) return send(404, { ok: false })
      const ip = req.socket.remoteAddress ?? ''
      const attempt = this.attempts.get(ip) ?? { count: 0, expires: Date.now() + 60000 }
      if (++attempt.count > 30 || this.sessions.size >= 4096 || this.attempts.size > 8192)
        return send(429, { ok: false })
      this.attempts.set(ip, attempt)
      if (start) return await this.start(origin, res)
      let name: string | undefined
      if (ldap) name = await this.bind(req, enabled)
      else {
        const key = hash(getCookie(req, ticketCookie))
        const entry = this.tickets.get(key)
        this.tickets.delete(key)
        res.setHeader('Set-Cookie', cookie(ticketCookie, '', 0))
        if (entry && entry.expires > Date.now()) name = entry.name
      }
      if (!name || !enabled(name) || this.closed) throw Error()
      const token = random()
      this.sessions.set(hash(token), { name, expires: Date.now() + 8 * 3600000 })
      return send(200, { ok: true, token })
    } catch {
      if (start || finish) {
        res.writeHead(303, { Location: '/?signed=error', 'Set-Cookie': cookie(flowCookie, '', 0) })
        res.end()
      } else send(401, { ok: false })
    }
  }
}
