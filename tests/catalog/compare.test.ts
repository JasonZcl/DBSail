import test from 'node:test'
import assert from 'node:assert/strict'
import { differences } from '../../src/shared/catalog/compare'
import { col, obj } from '../../src/server/drivers/base'
import type { Catalog, Table } from '../../src/shared/model'

const schema = (...tables: Table[]): Catalog => ({ version: '', database: 'db', schema: 'main', tables })
test('Structural comparison generates only additive SQL and leaves unsafe changes for review', () => {
  const a = obj('order', 'table'),
    b = obj('order', 'table')
  a.columns = [
    col('id', 'INTEGER', { pk: true }),
    col('date', 'DATE', { nullable: false }),
    col('info', 'TEXT', { default: '123' }),
    col('raw', 'BLOB'),
  ]
  b.columns = [
    col('id', 'integer', { pk: true }),
    col('info', 'TEXT', { default: '432' }),
    col('old', 'TEXT'),
  ]
  const source = schema(a)
  assert.deepEqual(differences(source, source, 'sqlite', 'sqlite'), [])
  const changes = differences(source, schema(b), 'sqlite', 'sqlite')
  assert.equal(changes.find((row) => row.object === '列 · old')?.status, 'extra')
  assert.equal(changes.find((row) => row.object === '列 · info')?.status, 'different')
  assert.equal(changes.find((row) => row.object === '列 · date')?.status, 'missing')
  assert.deepEqual(
    changes.flatMap((row) => (row.sql ? [row.sql] : [])),
    ['ALTER TABLE "main"."order" ADD COLUMN "date" DATE;'],
  )
  assert.equal(differences(source, schema(), 'sqlite')[0].sql, undefined)
})
test('Table creation drafts use destination syntax and leave existing target-only objects alone', () => {
  const table = obj('sales', 'table')
  table.columns = [col('id', 'INTEGER', { pk: true }), col('comment', 'TEXT')]
  const list = differences(
    schema(table),
    { ...schema(obj('extra', 'view')), schema: 'destination', database: 'destination' },
    'mysql',
    'postgres',
  )
  assert.equal(list.find((d) => d.table === 'extra')?.sql, undefined)
  const ddl = list.find((d) => d.table === 'sales')?.sql ?? ''
  assert.match(ddl, /CREATE TABLE `destination`.`sales`/)
  assert.match(ddl, /PRIMARY KEY \(`id`\)/)
  assert.ok(!ddl.includes('DROP'))
})
