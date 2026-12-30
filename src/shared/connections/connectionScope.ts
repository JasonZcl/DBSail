import { canSwitchDatabase, engines, hasSchemas, type Engine, type Profile } from '../model'

// A target belongs to one saved data source. Use a reversible key so drafts,
// history and favorites can be restored without storing another connection.
// Database names can contain dots, slashes, quotes, Unicode and delimiters.
const bytes = new TextEncoder()
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
function encode(name: string) {
  return Array.from(bytes.encode(name), (b) => b.toString(16).padStart(2, '0')).join('')
}
function decode(text: string) {
  if (!/^(?:[a-f0-9]{2}){1,512}$/.test(text)) return
  try {
    const name = utf8.decode(Uint8Array.from(text.match(/../g)!, (h) => parseInt(h, 16)))
    if (name && !name.includes('\0')) return name
  } catch {
    /* Invalid UTF-8 cannot name an object. */
  }
}
export const sourceId = (id: string) => id.split('~', 1)[0]
export const isSource = (id: string) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id)
// Preserve the original PostgreSQL encoding. Other engines carry a type
// tag so restoring a target cannot change its driver or authentication scope.
export function targetScope(id: string) {
  if (typeof id !== 'string' || !id.includes('~') || id.length > 2150) return
  const parts = id.split('~')
  if (parts.length !== 3 || !isSource(parts[0])) return
  const database = decode(parts[1])
  if (!database) return
  const [hex, tag, ...extra] = parts[2].split('@')
  if (extra.length) return
  if (tag === undefined) {
    const schema = decode(hex)
    if (schema) return { source: parts[0], database, schema }
    return
  }
  const engine = tag as Engine
  if (!engines.includes(engine) || engine === 'postgres' || !canSwitchDatabase(engine)) return
  const schema = hex ? decode(hex) : ''
  if (schema === undefined || hasSchemas(engine) !== !!schema) return
  return { source: parts[0], database, schema, engine }
}
export const validSessionId = (id: string) => isSource(id) || !!targetScope(id)
export const databaseKey = (id: string, database: string) => sourceId(id) + '~' + encode(database)
function explicitKey(source: Profile, database: string, schema: string) {
  const suffix = source.engine === 'postgres' ? '' : '@' + source.engine
  return databaseKey(source.id, database) + '~' + encode(schema) + suffix
}
export function targetId(source: Profile, database: string, schema = '') {
  if (!hasSchemas(source.engine)) schema = ''
  return database === source.database && schema === source.schema
    ? sourceId(source.id)
    : explicitKey(source, database, schema)
}
export function targetPath(p: Pick<Profile, 'engine' | 'database' | 'schema'>) {
  return p.database + (hasSchemas(p.engine) && p.schema ? ' / ' + p.schema : '')
}
export function resolveTarget(source: Profile, id: string): Profile | undefined {
  if (id === source.id) return source
  const scope = targetScope(id)
  if (!scope || scope.source !== source.id || source.engine !== (scope.engine ?? 'postgres')) return
  const { database, schema } = scope
  // Changing the service in an Oracle connect descriptor changes the endpoint.
  if ((source.engine === 'oracle' || source.engine === 'duckdb') && database !== source.database) return
  const target = { ...source, id, database, schema }
  return { ...target, name: source.name + ' · ' + targetPath(target) }
}

// The data source id doubles as the live entry session. Persist the actual
// location so changing the entry database cannot redirect an existing draft.
export function storedTarget(profile: Profile) {
  return canSwitchDatabase(profile.engine) &&
    profile.database &&
    (!hasSchemas(profile.engine) || profile.schema)
    ? explicitKey(profile, profile.database, hasSchemas(profile.engine) ? profile.schema : '')
    : profile.id
}
export function liveTarget(source: Profile, id: string) {
  const scope = targetScope(id)
  return scope && resolveTarget(source, id) ? targetId(source, scope.database, scope.schema) : id
}
export function rebaseTarget(previous: Profile, next: Profile, id: string) {
  if (
    !canSwitchDatabase(previous.engine) ||
    previous.engine !== next.engine ||
    previous.id !== next.id ||
    sourceId(id) !== previous.id
  )
    return id
  return liveTarget(next, id === previous.id ? storedTarget(previous) : id)
}
export function targetLabel(profile: Profile) {
  return canSwitchDatabase(profile.engine) && isSource(profile.id)
    ? profile.name + ' · ' + targetPath(profile)
    : profile.name
}
