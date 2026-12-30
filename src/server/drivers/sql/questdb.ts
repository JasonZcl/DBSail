import { tr } from '../../../shared/i18n'
import type { Table } from '../../../shared/model'
import { literal } from '../../../shared/sql/statements'
import { col, obj } from '../base'
import { PgWireDriver } from './postgres'

export class QuestDriver extends PgWireDriver {
  private version = ''
  private reconnect = false
  async open() {
    await this.openWire()
    const build = String(await this.scalar('SELECT build()'))
    const version = build.match(/QuestDB\s+[^,\s]+/i)?.[0]
    if (!version) throw new Error(tr('请检查 QuestDB 的 PGWire 端口，默认为 8812。'))
    this.version = version
  }
  async probe() {
    return { version: this.version, databases: [this.profile.database || 'qdb'], schemas: [] }
  }
  // PGWire has no pg_cancel_backend. This inspector never holds a user
  // transaction. Close the active socket and reconnect lazily on the next read.
  async cancel() {
    this.reconnect = true
    this.broken = true
    await this.db?.end()
  }
  protected async ensureWire() {
    if (this.reconnect) {
      this.reconnect = false
      await this.openWire()
    }
    return super.ensureWire()
  }
  async catalog() {
    const tables: Table[] = []
    const meta = await this.rows(
      'SELECT table_name, designatedTimestamp, partitionBy, walEnabled FROM tables() ORDER BY table_name',
    )
    for (const [name, time, partition, wal] of meta) {
      if (this.reconnect) throw new Error(tr('操作已取消'))
      const table = obj(
        String(name),
        'table',
        [
          time ? tr('时间戳 ') + time : '',
          partition && partition !== 'NONE' ? tr('分区 ') + partition : '',
          wal ? 'WAL' : '',
        ]
          .filter(Boolean)
          .join(' · '),
      )
      const columns = await this.rows(
        'SELECT "column", "type", indexed, designated FROM table_columns(' +
          literal('questdb', table.name) +
          ')',
      )
      for (const [key, type, indexed, designated] of columns) {
        const name = String(key)
        table.columns.push(
          col(name, String(type), {
            comment: designated ? tr('指定时间戳') : undefined,
            nullable: !designated,
          }),
        )
        if (indexed) table.indexes.push({ name: 'INDEX ' + name, columns: [name], unique: false })
      }
      tables.push(table)
    }
    return { version: this.version, database: this.profile.database || 'qdb', schema: '', tables }
  }
  async ddl(table: Table) {
    return String(await this.scalar('SHOW CREATE TABLE ' + this.q(table.name)))
  }
}
