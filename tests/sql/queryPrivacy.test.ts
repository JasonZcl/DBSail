import { test } from 'node:test'
import assert from 'node:assert/strict'
import { containsCredentials } from '../../src/shared/sql/queryPrivacy'
import { DEMO_ID } from '../../src/shared/model'
import { workspace } from '../fixtures/liveWorkspace'

test('credential-bearing SQL is recognized separately from ordinary columns and literals', () => {
  for (const sql of [
    "ALTER ROLE example LOGIN PASSWORD 'fixture'",
    'CREATE USER "example" WITH ENCRYPTED PASSWORD :secret',
    "ALTER USER example IDENTIFIED BY 'fixture'",
    "CREATE LOGIN test_user WITH PASSWORD = 'fixture'",
    "SELECT 1; SET PASSWORD FOR user='fixture'; SELECT 2",
    "CREATE OR REPLACE SECRET x (TYPE dummy, KEY_ID 'fixture')",
    "CHANGE REPLICATION SOURCE TO SOURCE_PASSWORD = 'fixture'",
    "SELECT 'postgresql://fixture:fixture@localhost/example'",
    "CREATE DATABASE SCOPED CREDENTIAL sample WITH IDENTITY='sample', SECRET='example'",
  ])
    assert.ok(containsCredentials(sql, 'postgres'), sql)
  for (const sql of [
    "SELECT 'ALTER USER example IDENTIFIED BY password' AS label",
    "SELECT password FROM users WHERE name = 'user'",
    'CREATE TABLE secret(id INTEGER,password TEXT)',
    'CREATE TABLE accounts(id INT, secret INTEGER)',
    'UPDATE t SET ref=:password',
    '-- SET PASSWORD FOR example\\nSELECT 1',
    "CREATE ROLE example; SELECT 'PASSWORD'",
    "SELECT 'postgresql://fixture@localhost/example'",
  ])
    assert.ok(!containsCredentials(sql, 'postgres'), sql)
})
test('the service omits credential batches and manual temporary queries from durable history even on error', async (t) => {
  const { run, close } = workspace()
  t.after(close)
  const id = DEMO_ID
  await run('connect', { id })
  const runSql = (sql: string, history = true) =>
    run('execute', { id, sql, history, maxRows: 3, approved: true })
  await runSql("SELECT 'ordinary'")
  const before = await run('history', undefined)
  assert.equal(before.length, 1)
  const result = await runSql("SELECT 1; ALTER USER fixture IDENTIFIED BY 'fixture';")
  assert.ok(result.results[1].error)
  await runSql("SELECT 'temporary'", false)
  await runSql("SELECT 'mysql://fixture:fixture@localhost/db'")
  assert.deepEqual(await run('history', undefined), before)
  await runSql("SELECT 'ordinary again'")
  assert.equal((await run('history', undefined)).length, 2)
})
