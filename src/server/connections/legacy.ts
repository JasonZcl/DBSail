import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { profileKey } from '../../shared/connections/portable'
import { isFileEngine, type Credentials, type Profile } from '../../shared/model'
import { tr } from '../../shared/i18n'
import { validate } from '../validation'
import type { Store } from '../store'

function endpoint(p: Profile) {
  const file = process.platform === 'win32' ? p.file.toLowerCase() : p.file
  return JSON.stringify([
    p.engine,
    p.host?.toLowerCase(),
    p.port,
    p.user,
    p.database,
    p.schema,
    p.authDatabase,
    file,
    p.tls,
    p.ca,
    p.serverKey || '',
    p.ssh,
    p.readOnly,
    p.env,
  ])
}

// Import is a one-time copy of validated connection metadata only. Browser
// files stay in place. The original database file and profile are never moved.
export function mergeLegacy(legacy: Store, destination: Store, normalize: (input: Credentials) => Profile) {
  const incoming = legacy.profiles
  const all = destination.profiles
  const names = new Set(['sail demo', ...all.map((x) => profileKey(x.profile.name))])
  const endpoints = new Set(all.map((x) => endpoint(x.profile)))
  const result = { added: 0, duplicates: 0, skipped: 0 }
  for (const { profile } of incoming) {
    try {
      if (profile.ssh || profile.demo) throw Error()
      const input = validate('save', { profile: { ...profile, id: '' } }) as Credentials
      const p = input.profile
      if (isFileEngine(p.engine)) {
        const folder = join(legacy.root, 'databases')
        if (
          dirname(p.file) !== folder ||
          lstatSync(folder).isSymbolicLink() ||
          lstatSync(p.file).isSymbolicLink() ||
          !lstatSync(p.file).isFile() ||
          dirname(realpathSync(p.file)) !== realpathSync(folder) ||
          !(p.engine === 'sqlite' ? /\.(db|sqlite|sqlite3|db3)$/i : /\.(duckdb|ddb)$/i).test(basename(p.file))
        )
          throw Error()
      }
      const next = normalize(input)
      const key = endpoint(next)
      if (endpoints.has(key)) {
        result.duplicates++
        continue
      }
      const name = next.name
      let n = 1
      while (names.has(profileKey(next.name)))
        next.name = name.slice(0, 470) + ' · ' + tr('浏览器工作区') + ' ' + n++
      next.id = randomUUID()
      names.add(profileKey(next.name))
      endpoints.add(key)
      all.push({ profile: next })
      result.added++
    } catch {
      result.skipped++
    }
  }
  if (result.added) destination.put(all)
  return result
}
