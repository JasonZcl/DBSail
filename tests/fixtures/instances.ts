import { readFileSync } from 'node:fs'
import { isMysql, isPg, type Credentials } from '../../src/shared/model'

const instances: Credentials[] = process.env.DBSAIL_TEST_CONFIG
  ? JSON.parse(readFileSync(process.env.DBSAIL_TEST_CONFIG, 'utf8'))
  : []

// Never run the destructive integration suite against a read-only profile
// or a supplied local file. File tests create their own disposable databases.
export const external = instances.filter(
  ({ profile: p }) => (isMysql(p.engine) || isPg(p.engine)) && !p.readOnly,
)
export const enterprise = instances.filter(
  ({ profile: p }) => (p.engine === 'oracle' || p.engine === 'sqlserver') && !p.readOnly,
)
export const clickhouse = instances.filter(({ profile: p }) => p.engine === 'clickhouse')
export const mongo = instances.filter(({ profile: p }) => p.engine === 'mongodb')
export const redis = instances.filter(({ profile: p }) => p.engine === 'redis')

export const explorers = instances.filter(({ profile: p }) =>
  ['elasticsearch', 'opensearch', 'neo4j', 'questdb'].includes(p.engine),
)

export const firebirds = instances.filter(({ profile: p }) => p.engine === 'firebird')
export const prometheus = instances.filter(({ profile: p }) => p.engine === 'prometheus')
