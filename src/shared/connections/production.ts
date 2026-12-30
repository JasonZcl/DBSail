import { isFileEngine, type Profile } from '../model'
import { targetPath } from './connectionScope'

// A guard against stale clients and accidental writes, not an authorization
// token. Never include passwords, keys, certificates or connection URLs.
export function productionTarget(p: Profile, table?: string) {
  if (p.env !== 'prod') return undefined
  return JSON.stringify([
    p.id,
    p.engine,
    p.host,
    p.port,
    p.user,
    p.database,
    p.schema,
    p.file,
    p.ssh?.host,
    p.ssh?.port,
    p.ssh?.user,
    table,
  ])
}

export function productionNotice(p: Profile) {
  if (p.env !== 'prod' || p.readOnly) return
  const location = isFileEngine(p.engine)
    ? p.file || p.database
    : (p.ssh ? p.ssh.host + ':' + p.ssh.port + ' → ' : '') +
      (p.host.includes(':') ? '[' + p.host + ']' : p.host) +
      ':' +
      p.port
  const scope = targetPath(p)
  // A single-line field cannot represent every valid database identifier.
  // Keep the full address visible even when a short fallback is needed.
  const phrase =
    scope && scope.length <= 80 && scope.trim() === scope && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(scope)
      ? scope
      : 'PROD'
  return { location, scope, phrase }
}
export type ProductionNotice = NonNullable<ReturnType<typeof productionNotice>>
