import { canSwitchDatabase, engines } from '../shared/model'
import { storedTarget, targetLabel } from '../shared/connections/connectionScope'
import { tr } from '../shared/i18n'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { templateIssue } from '../shared/sql/templates'
import type { SqlTemplate, HistoryEntry, Profile, Script, Params } from '../shared/model'

export interface Vault {
  available(): boolean
  encrypt(value: string): Promise<string>
  decrypt(value: string): Promise<string>
}
export interface Saved {
  profile: Profile
  secret?: string
}
class WorkspaceFileError extends Error {
  readonly code = 'WORKSPACE_FILE'
}
// An absent collection is empty. A malformed or inaccessible one must never
// be passed to a read-modify-write operation as if it were an empty array.
function readList<T>(path: string, valid: (item: T) => boolean, shared = false): T[] {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (
      Array.isArray(data) &&
      data.every((item) => item && typeof item === 'object' && !Array.isArray(item) && valid(item))
    )
      return data
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
  }
  const filename = (shared ? 'shared/' : '') + path.split(/[\\/]/).at(-1)
  throw new WorkspaceFileError(tr('无法读取配置文件 ') + filename + tr('，已保留原文件'))
}
export function write(path: string, value: unknown) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flush: true })
    renameSync(tmp, path)
  } finally {
    rmSync(tmp, { force: true })
  }
}
export class Store {
  constructor(
    readonly root: string,
    readonly shared: string,
    readonly user: string,
  ) {
    for (const dir of [root, shared]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  get profiles() {
    return readList<Saved>(
      join(this.root, 'connections.json'),
      ({ profile: p, secret }) =>
        !!p &&
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        ['prod', 'local', 'dev', 'test'].includes(p.env) &&
        typeof p.readOnly === 'boolean' &&
        engines.includes(p.engine) &&
        typeof p.file === 'string' &&
        typeof p.database === 'string' &&
        typeof p.schema === 'string' &&
        (secret === undefined || typeof secret === 'string'),
    )
  }
  put(entries: Saved[]) {
    write(join(this.root, 'connections.json'), entries)
  }
  // Older releases represented the default database by the bare source id.
  // Anchor only those references before changing the default. Explicit targets
  // stay untouched, and neither shared SQL nor the script timestamps change.
  pinSourceReferences(previous: Profile, next: Profile) {
    if (
      !canSwitchDatabase(previous.engine) ||
      next.engine !== previous.engine ||
      previous.id !== next.id ||
      (previous.database === next.database && previous.schema === next.schema)
    )
      return
    const pinned = storedTarget(previous)
    const scripts = this.scripts(false)
    const history = this.history()
    if (scripts.some((s) => s.profileId === previous.id))
      write(
        this.path(false),
        scripts.map((s) => (s.profileId === previous.id ? { ...s, profileId: pinned } : s)),
      )
    if (history.some((h) => h.profile === previous.id))
      write(
        join(this.root, 'history.json'),
        history.map((h) =>
          h.profile === previous.id ? { ...h, profile: pinned, name: targetLabel(previous) } : h,
        ),
      )
  }
  history() {
    return readList<HistoryEntry>(
      join(this.root, 'history.json'),
      (e) =>
        typeof e.id === 'string' &&
        typeof e.sql === 'string' &&
        typeof e.name === 'string' &&
        typeof e.profile === 'string' &&
        Number.isFinite(e.time),
    )
  }
  clearHistory() {
    this.history()
    write(join(this.root, 'history.json'), [])
  }
  removeHistory(ids: string[]) {
    // Keep entries created on other pages after the user opened the confirmation dialog.
    const remove = new Set(ids)
    const kept = this.history().filter((item) => !remove.has(item.id))
    write(join(this.root, 'history.json'), kept)
    return kept
  }
  record(entries: HistoryEntry[]) {
    const history = [...entries, ...this.history()].slice(0, 300)
    let size = 0
    write(
      join(this.root, 'history.json'),
      history.filter((e) => (size += e.sql.length) < 2500000),
    )
  }
  templates() {
    return readList<SqlTemplate>(
      join(this.root, 'templates.json'),
      (t) =>
        typeof t.id === 'string' &&
        typeof t.name === 'string' &&
        typeof t.trigger === 'string' &&
        typeof t.sql === 'string',
    )
  }
  private currentTemplates(ref: { id?: string; updated?: number }) {
    const entries = this.templates()
    if (ref.id && !entries.some((t) => t.id === ref.id && t.updated === ref.updated))
      throw new Error(tr('模板已被修改或删除，请刷新列表后重试'))
    return entries.filter((t) => t.id !== ref.id)
  }
  saveTemplate(draft: Params<'saveTemplate'>) {
    const entries = this.currentTemplates(draft)
    const error = templateIssue(draft, entries)
    if (error) throw Error(error)
    const item = {
      ...draft,
      id: draft.id || randomUUID(),
      updated: Math.max(Date.now(), (draft.updated ?? 0) + 1),
    }
    entries.unshift(item)
    write(join(this.root, 'templates.json'), entries)
    return entries
  }
  deleteTemplate(ref: Params<'deleteTemplate'>) {
    const entries = this.currentTemplates(ref)
    write(join(this.root, 'templates.json'), entries)
    return entries
  }
  private path(shared: boolean) {
    return join(shared ? this.shared : this.root, 'scripts.json')
  }
  private scripts(shared: boolean) {
    return readList<Script>(
      this.path(shared),
      (s) =>
        typeof s.id === 'string' &&
        typeof s.owner === 'string' &&
        typeof s.name === 'string' &&
        typeof s.sql === 'string',
      shared,
    )
  }
  library() {
    return [...this.scripts(false), ...this.scripts(true)].sort((a, b) => b.updated - a.updated)
  }
  saveScript(args: Params<'saveScript'>) {
    const scripts = this.scripts(args.shared)
    const current = scripts.find((s) => s.id === args.id)
    if (args.id && !current) throw new Error(tr('脚本已被移除，请另存为新脚本'))
    if (current && current.owner !== this.user) throw new Error(tr('请将其他成员的脚本另存为副本'))
    if (current && current.updated !== args.updated)
      throw new Error(tr('脚本已在其他窗口更改，请重新打开或另存为副本'))
    const script: Script = {
      ...args,
      id: args.id || randomUUID(),
      owner: this.user,
      updated: Date.now(),
      profileId: args.shared ? undefined : args.profileId,
    }
    const out = [script, ...scripts.filter((s) => s.id !== script.id)]
    if (out.reduce((n, s) => n + s.sql.length, 0) > 10_000_000)
      throw new Error(tr('脚本库空间已满，请先整理脚本'))
    write(this.path(args.shared), out)
    return script
  }
  deleteScript(args: Params<'deleteScript'>) {
    const scripts = this.scripts(args.shared)
    if (scripts.find((s) => s.id === args.id)?.owner !== this.user) throw new Error(tr('只能删除自己的脚本'))
    write(
      this.path(args.shared),
      scripts.filter((s) => s.id !== args.id),
    )
  }
}
