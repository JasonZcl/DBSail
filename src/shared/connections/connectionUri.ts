import { tr } from '../i18n'
import { blankProfile, isMysql, isPg, type Engine, type Profile } from '../model'
import { validRedisDatabase } from '../explore/redis'

type ParsedConnection = { profile: Profile; password?: string }
const schemes = new Map<string, Engine>([
  ['postgres', 'postgres'],
  ['postgresql', 'postgres'],
  ['mysql', 'mysql'],
  ['mariadb', 'mariadb'],
  ['redis', 'redis'],
  ['rediss', 'redis'],
  ['mongodb', 'mongodb'],
  ['bolt', 'neo4j'],
  ['bolt+s', 'neo4j'],
])
function invalid(): never {
  throw Error(tr('连接 URL 格式无效。请检查主机、端口和百分号编码。'))
}
function unsupported(): never {
  throw Error(tr('连接 URL 包含不支持或冲突的选项，请改为手动填写。'))
}
function decode(raw: string) {
  let value: string
  try {
    value = decodeURIComponent(raw)
  } catch {
    return invalid()
  }
  if (value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) return invalid()
  return value
}
const flag = (v: string) => (/^(1|true)$/i.test(v) ? true : /^(0|false)$/i.test(v) ? false : unsupported())

// Only parse a single explicit endpoint. Do not pass the supplied URI to a
// driver, preserve it in a profile, or put user-controlled text into errors.
export function parseConnectionUri(input: string, selected?: Engine): ParsedConnection {
  const raw = input.trim()
  if (!raw || raw.length > 8192 || /[\\#\s]/.test(raw)) return invalid()
  const match = /^(jdbc:)?([a-z][a-z0-9+.-]*):\/\/([^/?]+)(?:\/([^/?]*))?(?:\?(.*))?$/i.exec(raw)
  if (!match) return invalid()
  const [, jdbc, protocol, authority, rawDatabase = '', query = ''] = match
  const scheme = protocol.toLowerCase()
  const engine = schemes.get(scheme)
  if (!engine || (jdbc && !['mysql', 'mariadb', 'postgres'].includes(engine)))
    throw Error(tr('请使用支持的单主机 URL。集群、SRV 和文件地址请手动配置。'))
  const parts = authority.split('@')
  if (parts.length > 2) return invalid()
  const target = parts.pop()!
  const host = /^(\[[\dA-Fa-f:.]+\]|[a-z0-9_][a-z0-9_.-]*)(?::([0-9]{1,5}))?$/i.exec(target)
  if (!host) return invalid()
  const profile = blankProfile(
    engine === 'mysql' && selected && isMysql(selected) && selected !== 'mariadb'
      ? selected
      : engine === 'postgres' && selected && isPg(selected)
        ? selected
        : engine,
  )
  profile.host = host[1]
  if (profile.host.startsWith('[')) {
    try {
      profile.host = new URL('http://' + profile.host).hostname.slice(1, -1)
    } catch {
      return invalid()
    }
  }
  if (host[2] !== undefined) {
    profile.port = Number(host[2])
    if (profile.port < 1 || profile.port > 65535) return invalid()
  }
  let user: string | undefined, password: string | undefined
  if (parts.length) {
    const split = parts[0].indexOf(':')
    user = decode(split < 0 ? parts[0] : parts[0].slice(0, split))
    if (split >= 0) password = decode(parts[0].slice(split + 1))
  }
  const db = decode(rawDatabase)
  if (/[\/\\]/.test(db) || db === '..' || db === '.' || db.trim() !== db) return invalid()
  if (db) profile.database = db
  if (engine === 'mongodb') profile.authDatabase = db || 'admin'
  if (engine === 'redis' && !validRedisDatabase(profile.database)) return invalid()
  let tls: boolean | undefined = scheme === 'rediss' || scheme === 'bolt+s' ? true : undefined
  const seen = new Set<string>()
  if (query)
    for (const pair of query.split('&')) {
      const eq = pair.indexOf('=')
      if (eq <= 0) return invalid()
      const key = decode(pair.slice(0, eq)).toLowerCase()
      const value = decode(pair.slice(eq + 1))
      if (seen.has(key)) return unsupported()
      seen.add(key)
      if (key === 'user' && user === undefined) user = value
      else if (key === 'password' && password === undefined) password = value
      else if (key === 'authsource' && engine === 'mongodb' && value) profile.authDatabase = value
      else if (key === 'directconnection' && engine === 'mongodb' && flag(value)) continue
      else if (key === 'currentschema' && engine === 'postgres' && value && !value.includes(','))
        profile.schema = value
      else if (key === 'readonly' && flag(value)) profile.readOnly = true
      else if (key === 'sslmode' && tls === undefined && (isMysql(engine) || engine === 'postgres')) {
        const mode = value.toLowerCase().replaceAll('_', '-')
        if (['disable', 'disabled'].includes(mode)) tls = false
        else if (
          [
            'require',
            'required',
            'verify-ca',
            'verify-full',
            'verify-identity',
            'prefer',
            'preferred',
          ].includes(mode)
        )
          tls = true
        else return unsupported()
      } else if (tls === undefined && (['ssl', 'tls'].includes(key) || (key === 'usessl' && isMysql(engine))))
        tls = flag(value)
      else return unsupported()
    }
  if (user !== undefined) profile.user = user || (engine === 'redis' ? 'default' : '')
  if ((!profile.user.trim() && password) || profile.user !== profile.user.trim()) return invalid()
  if (tls !== undefined) profile.tls = tls
  return { profile, password }
}
