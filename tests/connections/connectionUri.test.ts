import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseConnectionUri as parse } from '../../src/shared/connections/connectionUri'

test('URI parser fills only connection fields and keeps percent-decoded passwords out of profiles', () => {
  const { profile, password } = parse(
    'postgresql://dev%40people:abc%3A%40%2F%23%25%2B@[::1]:5544/%E8%AE%A2%E5%8D%95?sslmode=require&currentSchema=sales',
  )
  assert.equal(password, 'abc:@/#%+')
  assert.equal(profile.engine, 'postgres')
  assert.equal(profile.user, 'dev@people')
  assert.equal(profile.host, '::1')
  assert.equal(profile.port, 5544)
  assert.equal(profile.database, '订单')
  assert.equal(profile.schema, 'sales')
  assert.equal(profile.tls, true)
  assert.ok(!JSON.stringify(profile).includes('abc'))
  assert.equal(profile.id, '')
  assert.equal(parse('jdbc:mysql://db.local:3307/orders?user=app&password=x%26y&useSSL=true').password, 'x&y')
  assert.equal(parse('jdbc:mariadb://db.local/test?sslMode=verify_identity').profile.tls, true)
  assert.equal(parse('jdbc:postgresql://db.local/dev?user=reader&ssl=true').profile.user, 'reader')
  assert.equal(parse('postgres://qa@db.local', 'cockroachdb').profile.port, 26257)
  assert.equal(parse('mysql://qa@db.local', 'tidb').profile.engine, 'tidb')
  assert.equal(parse('mysql://qa@db.local', 'seekdb').profile.port, 2881)
  assert.equal(parse('postgres://qa@db.local', 'mysql').profile.engine, 'postgres')
})
test('URI parser maps direct auth databases, Redis ACL and Bolt encryption', () => {
  assert.equal(parse('mongodb://u:p@localhost/shop').profile.authDatabase, 'shop')
  assert.equal(
    parse('mongodb://u:p@localhost/shop?authSource=admin&directConnection=true').profile.authDatabase,
    'admin',
  )
  assert.equal(parse('mongodb://localhost/').profile.authDatabase, 'admin')
  const { profile, password } = parse('rediss://:p%3Ass@cache:6380/12')
  assert.equal(profile.database, '12')
  assert.equal(profile.user, 'default')
  assert.equal(profile.tls, true)
  assert.equal(password, 'p:ss')
  assert.equal(parse('redis://cache').profile.database, '0')
  assert.ok(parse('bolt+s://server:7687/graph').profile.tls)
})
test('URI parser rejects malformed endpoints and options without reflecting secrets in errors', () => {
  for (const url of [
    'https://test',
    'file:///data.db',
    'jdbc:sqlite:local',
    'postgres://',
    'postgres://a,b/db',
    'postgres://db:0/test',
    'postgres://u:secret@host:65536/a',
    'postgres://host:12/sales/other',
    'postgres://host/foo%2fbar',
    'postgres://db/..',
    'postgres://host/%00sales',
    'postgres://host/%ZZ',
    'postgres://host/wh ite',
    'postgres://u:secret@db#other',
    'postgres://u:secret@a@b/db',
    'postgres://user:secret@host/a?password=other',
    'mysql://host/db?allowPublicKeyRetrieval=true',
    'mysql://host/db?ssl=true&tls=false',
    'postgres://host/db?host=alternate',
    'postgres://host/db?sslmode=require&sslmode=disable',
    'mongodb+srv://cluster/db',
    'mongodb://a:27017,b:27017/db',
    'mongodb://a/db?directConnection=false',
    'rediss://host/2?tls=false',
    'redis://host/notanumber',
    'bolt+ssc://server',
    'mysql://[::::]/x',
  ])
    assert.throws(
      () => parse(url),
      (e: Error) => !e.message.includes('secret') && !e.message.includes(url),
    )
})
