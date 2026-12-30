import { tr } from '../../../shared/i18n'
import { isIP } from 'node:net'
import type { Db, MongoClient, Document } from 'mongodb'
import type { MongoQuery, MongoPage, MongoCollection, MongoSelection } from '../../../shared/explore/mongo'
import { validateMongoProfile } from '../../connections/mongoProfile'
import { InspectorDriver } from '../base'
import { parseMongoQuery } from './mongoQuery'

const maxBytes = 4 * 1024 * 1024
const maxTimeMS = 8000
function denied(error: unknown) {
  return (error as { code?: number })?.code === 13
}
export class MongoDriver extends InspectorDriver {
  private client?: MongoClient
  private db!: Db
  private version = 'MongoDB'
  private collections = new Map<string, MongoCollection>()
  private active?: AbortController

  async open() {
    if (this.tunnel) throw new Error(tr('MongoDB 当前仅支持直连。'))
    validateMongoProfile(this.profile)
    const { host, port, user, authDatabase, database, tls, ca } = this.profile
    if (!user && this.password) throw new Error(tr('使用 MongoDB 密码时请填写用户名。'))
    const { MongoClient } = await import('mongodb')
    const address = isIP(host) === 6 ? '[' + host + ']' : host
    const client = (this.client = new MongoClient('mongodb://' + address + ':' + port, {
      appName: 'DBSail',
      directConnection: true,
      ...(user
        ? { auth: { username: user, password: this.password }, authSource: authDatabase || 'admin' }
        : {}),
      tls,
      ...(tls && ca ? { ca } : {}),
      maxPoolSize: 2,
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 15000,
      retryWrites: false,
      retryReads: false,
    }))
    await client.connect()
    const db = (this.db = client.db(database))
    await db.command({ ping: 1 })
    try {
      const info = await db.admin().serverInfo()
      if (typeof info.version === 'string') this.version += ' ' + info.version
    } catch (err) {
      if (!denied(err)) throw err
    }
  }
  async close() {
    this.active?.abort()
    await this.client?.close()
  }
  async cancel() {
    this.active?.abort()
  }
  private async run<T>(task: (signal: AbortSignal) => Promise<T>) {
    const abort = (this.active = new AbortController())
    try {
      return await task(abort.signal)
    } catch (error) {
      if (abort.signal.aborted) throw new Error(tr('操作已取消'))
      if ((error as { code?: number }).code === 50)
        throw new Error(tr('读取超时，请缩小筛选范围或使用有索引的排序字段。'))
      throw error
    } finally {
      this.active = undefined
    }
  }
  async directory() {
    try {
      const reply = await this.db
        .admin()
        .listDatabases({ nameOnly: true, authorizedDatabases: true, maxTimeMS })
      return { databases: reply.databases.map((d) => d.name).sort(), schemaStats: [] }
    } catch (error) {
      if (!denied(error)) throw error
      return { databases: [this.profile.database], schemaStats: [], limited: true }
    }
  }
  async probe() {
    const { databases } = await this.directory()
    // ping alone also succeeds on an authentication-required endpoint.
    const cursor = this.db.listCollections(
      {},
      { authorizedCollections: true, nameOnly: true, maxTimeMS, batchSize: 1 },
    )
    try {
      await cursor.next()
    } finally {
      await cursor.close()
    }
    return { version: this.version, databases, schemas: [] }
  }
  async catalog() {
    const list = await this.db
      .listCollections({}, { nameOnly: true, authorizedCollections: true, maxTimeMS })
      .toArray()
    const collections = list
      .map(({ name, type = 'collection' }) => ({ name, type }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    this.collections = new Map(collections.map((item) => [item.name, item]))
    return { database: this.profile.database, schema: '', tables: [], version: this.version, collections }
  }
  private collection(name: string) {
    if (!this.collections.has(name)) throw new Error(tr('集合不存在或无权限，请刷新集合列表。'))
    return this.db.collection(name)
  }
  private async prepare(query: MongoSelection) {
    const collection = this.collection(query.collection)
    const parsed = parseMongoQuery(query)
    const { BSON } = await import('mongodb')
    let filter: Document
    try {
      filter = BSON.EJSON.deserialize(parsed.filter, { relaxed: false })
    } catch {
      throw new Error(tr('扩展 JSON 数值或类型无效，请检查筛选条件。'))
    }
    return { collection, BSON, filter, projection: parsed.projection, sort: parsed.sort }
  }
  async count(query: MongoSelection) {
    const { collection, filter } = await this.prepare(query)
    return this.run((signal) => collection.countDocuments(filter, { maxTimeMS: 30000, signal }))
  }
  async *documents(query: MongoSelection): AsyncGenerator<[string]> {
    const { collection, filter, projection, sort, BSON } = await this.prepare(query)
    const abort = (this.active = new AbortController())
    const cursor = collection.find(filter, {
      projection,
      sort,
      signal: abort.signal,
      promoteValues: false,
      batchSize: 128,
      maxTimeMS: 180000,
    })
    try {
      for await (const doc of cursor) yield [BSON.EJSON.stringify(doc, { relaxed: false })]
    } finally {
      this.active = undefined
      await cursor.close()
    }
  }
  async find(query: MongoQuery): Promise<MongoPage> {
    const { collection, BSON, filter, projection, sort } = await this.prepare(query)
    return this.run(async (signal) => {
      const cursor = collection.find(filter, {
        projection,
        sort,
        skip: query.offset,
        limit: query.size + 1,
        maxTimeMS,
        signal,
        promoteValues: false,
        batchSize: Math.min(20, query.size + 1),
      })
      const page: MongoPage = { documents: [] }
      let bytes = 0
      try {
        for await (const doc of cursor) {
          if (page.documents.length === query.size) {
            page.next = query.offset + page.documents.length
            break
          }
          const json = BSON.EJSON.stringify(doc, { relaxed: false })
          bytes += Buffer.byteLength(json)
          if (bytes > maxBytes) {
            if (!page.documents.length)
              throw new Error(tr('单篇文档超过 4 MiB，请通过字段选择减少返回内容。'))
            page.next = query.offset + page.documents.length
            break
          }
          page.documents.push(json)
        }
        return page
      } finally {
        await cursor.close()
      }
    })
  }
  async indexes(name: string) {
    const collection = this.collection(name)
    if (this.collections.get(name)?.type === 'view') throw new Error(tr('视图没有独立索引，请查看来源集合。'))
    const { BSON } = await import('mongodb')
    return this.run(async (signal) => {
      const options = { maxTimeMS, signal, promoteValues: false }
      const indexes = await collection.listIndexes(options).toArray()
      return indexes.map((index) => BSON.EJSON.stringify(index, { relaxed: false }))
    })
  }
}
