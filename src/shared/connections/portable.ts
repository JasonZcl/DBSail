import { tr } from '../i18n'
import { engines, environments, isFileEngine, isSearch, type Profile } from '../model'

// Explicitly enumerate portable metadata. Future credential fields must not
// silently start travelling with a connection list.
export const portableKeys = [
  'name',
  'engine',
  'host',
  'port',
  'database',
  'schema',
  'user',
  'authDatabase',
  'tls',
  'env',
  'readOnly',
  'color',
  'group',
  'pinned',
] as const
export type PortableProfile = Pick<Profile, (typeof portableKeys)[number]>
export const portable = (p: Profile) =>
  !p.demo && !p.managed && !isFileEngine(p.engine) && !p.ssh && !p.ca && !p.serverKey
export const profileKey = (name: string) => name.trim().toLowerCase()
const format = 'DBSail.connections.v1'
export function packConnections(profiles: Profile[]) {
  if (!profiles.length || profiles.length > 200) throw new Error(tr('每次请选择 1 到 200 个连接。'))
  const connections = profiles.map((p) => {
    if (!portable(p)) throw new Error(tr('本地文件、SSH 连接和自定义证书或公钥不能导出。'))
    return Object.fromEntries(portableKeys.map((key) => [key, p[key]]))
  })
  const json = JSON.stringify({ format, connections }, null, 2)
  // Don't generate a list that a fresh installation would refuse to open.
  unpackConnections(json)
  return json
}
export function unpackConnections(text: string): PortableProfile[] {
  if (new TextEncoder().encode(text).length > 2 * 1024 * 1024)
    throw new Error(tr('连接列表大小不能超过 2 MiB。'))
  let raw
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error(tr('无效的 JSON 文件。'))
  }
  if (
    raw?.format !== format ||
    !Array.isArray(raw.connections) ||
    !raw.connections.length ||
    raw.connections.length > 200
  )
    throw new Error(tr('请选择由 DBSail 导出的连接列表，每次最多 200 个。'))
  const names = new Set<string>()
  return raw.connections.map((p: PortableProfile, i: number) => {
    if (
      !p ||
      typeof p !== 'object' ||
      Object.keys(p).some((key) => !portableKeys.some((k) => k === key)) ||
      !engines.includes(p.engine) ||
      isFileEngine(p.engine) ||
      typeof p.env !== 'string' ||
      !Object.hasOwn(environments, p.env) ||
      !Number.isInteger(p.port) ||
      p.port < 1 ||
      p.port > 65535 ||
      [
        p.name,
        p.host,
        p.database,
        p.schema,
        p.user,
        p.color,
        p.group === undefined ? '' : p.group,
        p.authDatabase === undefined ? '' : p.authDatabase,
      ].some((v) => typeof v !== 'string' || v.length > 512 || /[\u0000-\u001f]/.test(v)) ||
      (!p.user.trim() && p.engine !== 'mongodb' && p.engine !== 'prometheus' && !isSearch(p.engine)) ||
      !p.name.trim() ||
      !p.host.trim() ||
      !p.database.trim() ||
      !/^#[0-9a-f]{6}$/i.test(p.color) ||
      typeof p.tls !== 'boolean' ||
      typeof p.readOnly !== 'boolean' ||
      (p.pinned !== undefined && typeof p.pinned !== 'boolean') ||
      (p.group?.length ?? 0) > 48
    )
      throw new Error(tr('第 {0} 个连接配置不合法或包含额外字段。', i + 1))
    const key = profileKey(p.name)
    if (names.has(key)) throw new Error(tr('文件中有同名连接，请先调整名称。'))
    names.add(key)
    return { ...p, readOnly: p.env === 'prod' || p.readOnly }
  })
}
