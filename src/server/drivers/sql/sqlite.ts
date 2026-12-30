import { tr } from '../../../shared/i18n'
import { DatabaseSync, constants, backup as sqliteBackup } from 'node:sqlite'
import { basename } from 'node:path'
import { existsSync } from 'node:fs'
import type { Cell, Grid, Table } from '../../../shared/model'
import { Driver, EMPTY, col, collector, obj } from '../base'

export class SqliteDriver extends Driver {
  private db!: DatabaseSync
  async open() {
    if (!existsSync(this.profile.file))
      throw new Error(tr('没有找到 SQLite 文件。请选择已有文件，或先新建数据库。'))
    const db = (this.db = new DatabaseSync(this.profile.file, {
      readOnly: this.profile.readOnly,
      timeout: 5000,
      enableForeignKeyConstraints: true,
      allowExtension: false,
      enableDoubleQuotedStringLiterals: false,
    }))
    db.exec('PRAGMA trusted_schema=OFF;')
    if (this.profile.readOnly) db.exec('PRAGMA query_only=ON')
    db.setAuthorizer((code, a, b) => {
      if (code === constants.SQLITE_ATTACH || code === constants.SQLITE_DETACH) return constants.SQLITE_DENY
      if (
        code === constants.SQLITE_FUNCTION &&
        ['load_extension', 'readfile', 'writefile'].includes((b ?? '').toLowerCase())
      )
        return constants.SQLITE_DENY
      if (
        code === constants.SQLITE_PRAGMA &&
        b != null &&
        [
          'trusted_schema',
          'writable_schema',
          'query_only',
          'temp_store_directory',
          'data_store_directory',
        ].includes((a ?? '').toLowerCase())
      )
        return constants.SQLITE_DENY
      return constants.SQLITE_OK
    })
  }
  get inTransaction() {
    return this.db.isTransaction
  }
  async close() {
    this.db?.close()
  }
  async backup(path: string, maxBytes: number, progress: (done: number, total: number) => void) {
    if (this.db.isTransaction) throw new Error(tr('备份前请先提交或回滚当前事务'))
    const pageSize = Number(this.db.prepare('PRAGMA page_size').get()?.page_size)
    const pages = Number(this.db.prepare('PRAGMA page_count').get()?.page_count)
    if (pageSize * pages > maxBytes) throw new Error(tr('数据库超过 2 GiB 备份上限'))
    if (!pages) throw new Error(tr('数据库为空，请先创建表再备份'))
    progress(0, pages)
    const total = await sqliteBackup(this.db, path, {
      rate: 256,
      progress: ({ remainingPages, totalPages }) => {
        if (totalPages * pageSize > maxBytes) throw new Error(tr('数据库超过 2 GiB 备份上限'))
        progress(totalPages - remainingPages, totalPages)
      },
    })
    progress(total, total)
    const copy = new DatabaseSync(path, { readOnly: true, allowExtension: false })
    try {
      copy.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
      const status = copy.prepare('PRAGMA quick_check(1)').get()
      if (status?.quick_check !== 'ok') throw new Error(tr('备份文件未通过 SQLite 一致性检查'))
    } finally {
      copy.close()
    }
  }
  async *stream(sql: string, params: Cell[]) {
    const statement = this.db.prepare(sql)
    statement.setReadBigInts(true)
    statement.setReturnArrays(true)
    for (const row of statement.iterate(...params.map((x) => (typeof x === 'boolean' ? Number(x) : x))))
      yield row as unknown as unknown[]
  }
  async query(sql: string, params: Cell[] = [], max = 10000) {
    const statement = this.db.prepare(sql)
    statement.setReadBigInts(true)
    statement.setReturnArrays(true)
    const args = params.map((x) => (typeof x === 'boolean' ? Number(x) : x))
    const grid: Grid = EMPTY()
    grid.fields = statement.columns().map((f) => ({
      name: f.name,
      type: f.type || '',
      origin: f.database === 'main' && f.table && f.column ? { table: f.table, column: f.column } : undefined,
    }))
    if (!grid.fields.length) {
      const before = this.db.prepare('SELECT total_changes() AS n').get()?.n
      const res = statement.run(...args)
      grid.affected =
        this.db.prepare('SELECT total_changes() AS n').get()?.n === before ? 0 : Number(res.changes)
    } else {
      const add = collector(grid, max)
      for (const row of statement.iterate(...args)) if (!add(row as unknown as unknown[])) break
      grid.fields.forEach((f, i) => {
        if (!f.type) {
          const sample = grid.rows.find((row) => row[i] !== null)?.[i]
          f.type = typeof sample === 'number' ? 'NUMERIC' : 'TEXT'
        }
      })
    }
    return grid
  }
  async probe() {
    return {
      version: 'SQLite ' + (await this.scalar('SELECT sqlite_version()')),
      databases: [basename(this.profile.file)],
      schemas: ['main'],
    }
  }
  async catalog() {
    const defs = await this.rows(
      "SELECT name, type, sql FROM main.sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type,name",
    )
    const tables = []
    for (const [name, kind, sql] of defs) {
      const t = obj(String(name), kind === 'view' ? 'view' : 'table')
      t.schema = 'main'
      let columns
      try {
        columns = await this.rows(
          'SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?,\'main\') WHERE hidden != 1 ORDER BY cid',
          [name],
        )
      } catch (error) {
        // SQLite resolves an entire view to list its fields. An unresolved
        // view or unavailable virtual table module is local to that object.
        // Propagate database-wide failures (I/O, corruption, locking, ...).
        const cause = error as Error & { code?: string; errcode?: number }
        if (
          cause.code !== 'ERR_SQLITE_ERROR' ||
          cause.errcode !== 1 ||
          (kind !== 'view' && !/^no such module:/i.test(cause.message))
        )
          throw error
        t.columnError = cause.message.slice(0, 512) || true
        tables.push(t)
        continue
      }
      const single = columns.filter((c) => c[4]).length === 1
      for (const [n, type, required, def, pk, hidden] of columns) {
        const auto =
          !!pk && single && String(type).toUpperCase() === 'INTEGER' && !/WITHOUT\s+ROWID/i.test(String(sql))
        t.columns.push(
          col(String(n), String(type || 'ANY'), {
            nullable: !required && !pk,
            default: def === null ? null : String(def),
            pk: !!pk,
            auto,
            generated: !!hidden,
          }),
        )
      }
      if (kind === 'view') {
        tables.push(t)
        continue
      }
      const refs = await this.rows(
        'SELECT "from", "table", "to", id FROM pragma_foreign_key_list(?,\'main\') ORDER BY id,seq',
        [name],
      )
      t.refs = refs.map(([c, r, target, id]) => ({
        column: String(c),
        table: String(r),
        target: String(target ?? ''),
        name: 'fk_' + id,
      }))
      for (const [idx, unique, origin] of await this.rows(
        'SELECT name, "unique", origin FROM pragma_index_list(?,\'main\')',
        [name],
      )) {
        const cols = await this.rows("SELECT name FROM pragma_index_info(?,'main') ORDER BY seqno", [idx])
        t.indexes.push({
          name: String(idx),
          columns: cols.map((c) => String(c[0] ?? tr('(表达式)'))),
          unique: !!unique,
          primary: origin === 'pk',
        })
      }
      tables.push(t)
    }
    return {
      version: (await this.probe()).version,
      schema: 'main',
      database: basename(this.profile.file),
      tables,
    }
  }
  async ddl(t: Table) {
    const rows = await this.rows(
      "SELECT sql FROM main.sqlite_schema WHERE tbl_name = ? AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 0 ELSE 1 END, name",
      [t.name],
    )
    return rows.map((r) => String(r[0]) + ';').join('\n\n')
  }
}
