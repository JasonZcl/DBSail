import { readFileSync } from 'node:fs'
import { isFileEngine, queryOnly, type Credentials } from '../src/shared/model'

const instances: Credentials[] = process.env.DBSAIL_TEST_CONFIG
  ? JSON.parse(readFileSync(process.env.DBSAIL_TEST_CONFIG, 'utf8'))
  : []

// Never run the destructive integration suite against a read-only profile
// or a supplied local file. File tests create their own disposable databases.
export const external = instances.filter(
  ({ profile: p }) => !isFileEngine(p.engine) && !queryOnly(p.engine) && !p.readOnly,
)
export const clickhouse = instances.filter(({ profile: p }) => p.engine === 'clickhouse')
