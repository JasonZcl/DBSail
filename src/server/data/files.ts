import { tr } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { constants, existsSync, mkdirSync, readdirSync, lstatSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { chmod, copyFile, link, mkdtemp, open, rm, stat } from 'node:fs/promises'
import Papa from 'papaparse'
import {
  engineNames,
  isSearch,
  type Cell,
  type Engine,
  type Params,
  type TaskProgress,
  type SavedFile,
} from '../../shared/model'
import { csvOptions } from '../../shared/data/exchange'
import { type SqlScope, insertScript } from '../../shared/sql/statements'
import { ensureRunning } from './bulk'

export type SavePath = (suggested: string) => Promise<string | undefined>
interface PendingFile {
  name: string
  path: string
  bytes: number
  dispose: () => Promise<void>
  timer: NodeJS.Timeout
}
export const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024

function safeName(raw: string) {
  const value = Array.from(raw.normalize().replace(/[\x00-\x1f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/gu, '_'))
    .slice(0, 100)
    .join('')
    .trim()
    .replace(/^\.+|[. ]+$/g, '')
  if (!value) return 'DBSail'
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(value) ? '_' + value : value
}
const remove = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
export async function publish(path: string, dest: string) {
  // A new hard link publishes the finished file in one operation and never
  // replaces an existing path. FAT and some network volumes require a copy.
  try {
    await link(path, dest)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') throw new Error(tr('同名文件已存在，请使用新文件名。'))
    if (!['EXDEV', 'EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(code || '')) throw error
    await copyFile(path, dest, constants.COPYFILE_EXCL)
  }
}
export async function restoreCopy(
  input: string | AsyncIterable<Buffer>,
  dest: string,
  engine: 'sqlite' | 'duckdb',
  copy: (source: string, target: string) => Promise<void>,
) {
  const duck = engine === 'duckdb'
  const name = engineNames[engine]
  if (existsSync(dest) || (duck && existsSync(dest + '.wal')))
    throw new Error(tr('目标数据库已存在，请使用新文件名。'))
  const dir = await mkdtemp(join(dirname(dest), '.dbsail-'))
  try {
    const src = typeof input === 'string' ? input : join(dir, 'upload.db')
    if (typeof input !== 'string') {
      const f = await open(src, 'wx', 0o600)
      try {
        let bytes = 0
        for await (const chunk of input) {
          bytes += chunk.length
          if (bytes > MAX_FILE_BYTES) throw new Error(tr('备份超过 2 GiB 上限。'))
          await f.writeFile(chunk)
        }
      } finally {
        await f.close()
      }
    }
    const info = await stat(src)
    if (!info.isFile() || info.size < 512 || info.size > MAX_FILE_BYTES)
      throw new Error(tr('请选择有效的 ') + name + tr(' 备份文件，最大 2 GiB。'))
    const f = await open(src, 'r')
    try {
      const head = Buffer.alloc(16)
      await f.read(head, 0, 16, 0)
      if (duck ? head.toString('ascii', 8, 12) !== 'DUCK' : head.toString() !== 'SQLite format 3\0')
        throw new Error(tr('无法识别 ') + name + tr(' 文件，请选择未加密的备份。'))
    } finally {
      await f.close()
    }
    const temp = join(dir, 'restored.db')
    await copy(src, temp)
    await chmod(temp, 0o600)
    if (duck && existsSync(dest + '.wal')) throw new Error(tr('同名 DuckDB 日志已存在，请使用新文件名。'))
    await publish(temp, dest)
  } finally {
    await remove(dir).catch(() => {})
  }
}

export class FileStore {
  private pending = new Map<string, PendingFile>()
  private root: string
  private closed = false
  private preparing = 0
  constructor(
    root: string,
    private choose?: SavePath,
  ) {
    this.root = join(root, 'exports')
    if (choose) return
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    // Sweep only stale directories created by DBSail after an unclean exit.
    for (const item of readdirSync(this.root, { withFileTypes: true })) {
      if (!item.isDirectory() || !/^\.dbsail-[a-zA-Z0-9]{6}$/.test(item.name)) continue
      const dir = join(this.root, item.name)
      const info = lstatSync(dir, { throwIfNoEntry: false })
      if (info?.isDirectory() && Date.now() - info.mtimeMs > 24 * 3600 * 1000)
        void remove(dir).catch(() => {})
    }
  }
  async create(
    name: string,
    ext: string,
    task: TaskProgress,
    produce: (path: string) => Promise<number | undefined>,
  ): Promise<SavedFile | null> {
    if (this.closed) throw new Error(tr('工作区已经关闭'))
    const suggested = safeName(name) + '.' + ext
    const dest = await this.choose?.(suggested)
    if (this.choose && !dest) return null
    if (dest && existsSync(dest)) throw new Error(tr('同名文件已存在，请使用新文件名。'))
    if (!dest && this.pending.size + this.preparing >= 5)
      throw new Error(tr('待下载文件过多，请先完成下载或等待 10 分钟。'))
    ensureRunning(task)
    this.preparing++
    let dir: string | undefined,
      keep = false
    try {
      dir = await mkdtemp(join(dest ? dirname(dest) : this.root, '.dbsail-'))
      const path = join(dir, 'result.' + ext)
      const rows = await produce(path)
      const { size: bytes } = await stat(path)
      if (!bytes || bytes > MAX_FILE_BYTES) throw new Error(tr('文件为空或超过 2 GiB 上限。'))
      await chmod(path, 0o600)
      if (this.closed) throw new Error(tr('工作区已经关闭'))
      ensureRunning(task)
      task.phase = 'finishing'
      if (dest) {
        if (ext === 'duckdb' && existsSync(dest + '.wal'))
          throw new Error(tr('同名 DuckDB 日志已存在，请使用新文件名。'))
        await publish(path, dest)
        return { name: basename(dest), rows, bytes }
      }
      const token = randomUUID()
      const folder = dir
      const dispose = () => remove(folder)
      const timer = setTimeout(() => {
        this.pending.delete(token)
        void dispose().catch(() => {})
      }, 600_000)
      timer.unref()
      this.pending.set(token, { name: suggested, path, bytes, timer, dispose })
      keep = true
      return { token, name: suggested, rows, bytes }
    } finally {
      this.preparing--
      if (dir && !keep) await remove(dir).catch(() => {})
    }
  }
  take(token: string) {
    const file = this.pending.get(token)
    if (file) {
      this.pending.delete(token)
      clearTimeout(file.timer)
      return file
    }
  }
  close() {
    this.closed = true
    return Promise.all(
      Array.from(this.pending.keys(), (id) =>
        this.take(id)!
          .dispose()
          .catch(() => {}),
      ),
    )
  }
}

export async function writeExport(
  path: string,
  params: Params<'exportTable'> | Params<'mongoExport'> | Params<'indexExport'>,
  engine: Engine,
  task: TaskProgress,
  source: AsyncIterable<Cell[][]>,
  schema?: SqlScope,
) {
  const { name, expected } = params
  const documents = 'collection' in params || 'index' in params
  const { columns, format, safe } = documents ? { columns: [], format: 'json' as const, safe: false } : params
  if (('collection' in params && engine !== 'mongodb') || ('index' in params && !isSearch(engine)))
    throw new Error(tr('导出来源与文档格式不匹配'))
  if (new Set(columns).size !== columns.length) throw new Error(tr('导出列不能重复'))
  const mismatch = documents
    ? tr('文档数量发生变化，请重新统计后再导出。')
    : tr('记录数发生变化，请刷新表格再导出。')
  const file = await open(path, 'wx', 0o600)
  let bytes = 0
  const write = async (text: string) => {
    bytes += Buffer.byteLength(text)
    if (bytes > MAX_FILE_BYTES) throw new Error(tr('文件超过 2 GiB，请筛选记录或减少导出列。'))
    await file.writeFile(text, 'utf8')
  }
  try {
    if (format === 'json') await write('[\n')
    if (format === 'csv' || format === 'tsv')
      await write('\uFEFF' + Papa.unparse([columns], csvOptions(safe, format)))
    const width = columns.reduce((s, c) => s + c.length + 5, name.length)
    const group = Math.max(1, Math.floor((1024 * 1024) / width))
    for await (const batch of source) {
      ensureRunning(task)
      if (task.done + batch.length > expected) throw new Error(mismatch)
      for (let i = 0; i < batch.length; i += group) {
        ensureRunning(task)
        const rows = batch.slice(i, i + group)
        switch (format) {
          case 'tsv':
          case 'csv':
            await write('\r\n' + Papa.unparse(rows, csvOptions(safe, format)))
            break
          case 'sql':
            await write(insertScript(engine, name, columns, rows, schema) + '\n')
            break
          case 'jsonl':
          case 'json': {
            const sep = format === 'jsonl' ? '\n' : ',\n'
            await write(
              (task.done ? sep : '') +
                rows
                  .map((row) => {
                    // The worker already encoded exact JSON or canonical EJSON.
                    if (documents) {
                      if (row.length !== 1 || typeof row[0] !== 'string') throw new Error(tr('文档编码无效'))
                      return row[0]
                    }
                    return JSON.stringify(Object.fromEntries(columns.map((key, k) => [key, row[k]])))
                  })
                  .join(sep),
            )
            break
          }
        }
        task.done += rows.length
      }
    }
    if (task.done !== expected) throw new Error(mismatch)
    if (format === 'jsonl') await write('\n')
    if (format === 'json') await write('\n]\n')
    ensureRunning(task)
    await file.sync()
    return task.done
  } finally {
    await file.close()
  }
}
