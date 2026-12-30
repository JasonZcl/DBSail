import { tr } from '../../../shared/i18n'
import { isIP } from 'node:net'
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import neo4j, { type Driver, type Transaction } from 'neo4j-driver'
import type { GraphResult } from '../../../shared/explore/types'
import type { Params } from '../../../shared/model'
import { InspectorDriver, EMPTY, collector } from '../base'
import { readCypher, graphParameters, GraphValues } from './cypher'

export class NeoDriver extends InspectorDriver {
  private db!: Driver
  private tx?: Transaction
  private canceled = false
  private version = ''
  private caDir?: string
  async open() {
    const p = this.profile
    const host = isIP(p.host) === 6 ? '[' + p.host + ']' : p.host
    let ca
    if (p.tls && p.ca) {
      // The official driver takes filenames, never paths provided by a client.
      this.caDir = await mkdtemp(join(tmpdir(), 'dbsail-neo4j-'))
      ca = join(this.caDir, 'ca.pem')
      await writeFile(ca, p.ca, { mode: 0o600, flag: 'wx' })
    }
    this.db = neo4j.driver('bolt://' + host + ':' + p.port, neo4j.auth.basic(p.user, this.password), {
      encrypted: p.tls,
      trust: ca ? 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES' : 'TRUST_SYSTEM_CA_SIGNED_CERTIFICATES',
      trustedCertificates: ca ? [ca] : undefined,
      connectionTimeout: 10000,
      connectionAcquisitionTimeout: 12000,
      maxConnectionPoolSize: 2,
      maxTransactionRetryTime: 0,
      telemetryDisabled: true,
    })
    const info = await this.db.getServerInfo()
    this.version = (info.agent || 'Neo4j').replace('/', ' ')
    await this.list('RETURN 1')
  }
  private session(database = this.profile.database) {
    return this.db.session({ database, defaultAccessMode: neo4j.session.READ, fetchSize: 100 })
  }
  private async list(sql: string, db?: string) {
    const s = this.session(db)
    try {
      const res = await s.run(sql, {}, { timeout: 10000 })
      return res.records.map((r) => String(r.get(0)))
    } finally {
      await s.close()
    }
  }
  async directory() {
    try {
      const databases = await this.list(
        "SHOW DATABASES YIELD name, currentStatus WHERE currentStatus = 'online' AND name <> 'system' RETURN name ORDER BY name LIMIT 2001",
        'system',
      )
      return { databases: databases.slice(0, 2000), schemaStats: [], limited: databases.length > 2000 }
    } catch {
      return { databases: [this.profile.database], schemaStats: [], limited: true }
    }
  }
  async probe() {
    const { databases } = await this.directory()
    return { version: this.version, databases, schemas: [] }
  }
  async catalog() {
    const labels = await this.list('CALL db.labels() YIELD label RETURN label ORDER BY label LIMIT 5000')
    const types = await this.list(
      'CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType ORDER BY relationshipType LIMIT 5000',
    )
    const properties = await this.list(
      'CALL db.propertyKeys() YIELD propertyKey RETURN propertyKey ORDER BY propertyKey LIMIT 5000',
    )
    return {
      version: this.version,
      database: this.profile.database,
      schema: '',
      tables: [],
      graph: { labels, types, properties },
    }
  }
  async cancel() {
    this.canceled = true
    if (this.tx?.isOpen()) await this.tx.rollback().catch(() => {})
  }
  async close() {
    try {
      await this.db?.close()
    } finally {
      if (this.caDir) {
        await unlink(join(this.caDir, 'ca.pem')).catch(() => {})
        await rmdir(this.caDir).catch(() => {})
      }
    }
  }
  async graph(args: Params<'graphQuery'>): Promise<GraphResult> {
    const cypher = readCypher(args.cypher)
    const params = graphParameters(args.parameters)
    const start = performance.now()
    const s = this.session()
    const grid = EMPTY()
    const add = collector(grid, args.limit)
    const values = new GraphValues()
    this.canceled = false
    try {
      const tx = (this.tx = await s.beginTransaction({ timeout: 30000 }))
      if (this.canceled) throw new Error(tr('操作已取消'))
      const plan = await tx.run('EXPLAIN ' + cypher, params)
      if (plan.summary.queryType !== 'r') throw new Error(tr('此连接仅允许 Neo4j 判定为只读的 Cypher 查询。'))
      if (this.canceled) throw new Error(tr('操作已取消'))
      const result = tx.run(cypher, params)
      const names = await result.keys()
      grid.fields = names.map((name) => ({ name, type: 'Cypher' }))
      for await (const row of result) {
        if (this.canceled) throw new Error(tr('操作已取消'))
        if (grid.rows.length === args.limit) {
          grid.more = true
          break
        }
        if (!add(names.map((_k, i) => values.cell(row.get(i))))) break
      }
      if (this.canceled) throw new Error(tr('操作已取消'))
      return {
        grid,
        nodes: [...values.nodes.values()],
        edges: [...values.edges.values()],
        duration: Math.round(performance.now() - start),
        clipped: values.clipped,
      }
    } catch (err) {
      if (this.canceled) throw new Error(tr('操作已取消'))
      throw err
    } finally {
      try {
        if (this.tx?.isOpen()) await this.tx.rollback()
      } finally {
        this.tx = undefined
        await s.close()
      }
    }
  }
}
