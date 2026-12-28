import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bindStatement,
  currentStatement,
  literal,
  pageSql,
  quote,
  splitSql,
  verb,
  warning,
  changeSql,
} from '../src/shared/sql'
import { obj, col } from '../src/server/drivers/base'

test('split SQL respects comments, escaped strings, nested blocks and dollar quotes', () => {
  const s = splitSql(
    `-- hello;
SELECT 'a;'';b', "semi;colon"; /* a /* b */ ; */
CREATE FUNCTION f() RETURNS void AS $tag$ BEGIN PERFORM 1; END; $tag$ LANGUAGE plpgsql;
SELECT E'it\\'s;ok'; -- no statement;`,
    'postgres',
  )
  assert.equal(s.length, 3)
  assert.deepEqual(s.map(verb), ['SELECT', 'CREATE', 'SELECT'])
  assert.equal(splitSql("SELECT 'a;'; # comment;\n SELECT `a;b`;", 'mysql').length, 2)
  assert.equal(
    splitSql(
      'CREATE TRIGGER x AFTER INSERT ON t BEGIN UPDATE t SET x=CASE WHEN x=0 THEN 2 ELSE 3 END; SELECT 4; END; SELECT 1;',
    ).length,
    2,
  )
  assert.equal(
    splitSql(
      'DELIMITER $$\nCREATE PROCEDURE test() BEGIN SELECT 1; SELECT 2; END$$\nDELIMITER ;\nCALL test();',
      'mariadb',
    ).length,
    2,
  )
})
test('statement at caret and safety check do not mistake literals or nested WHERE', () => {
  const sql = "select 1;\nUPDATE t SET name='where', x=(SELECT x FROM q WHERE y=0);"
  assert.equal(currentStatement(sql, 2, 'sqlite')?.sql, 'select 1')
  assert.match(warning(currentStatement(sql, 20, 'sqlite')!, false)!, /WHERE/)
  assert.equal(verb(splitSql('WITH a AS (SELECT 1) DELETE FROM orders;')[0]), 'DELETE')
  assert.equal(warning(splitSql('UPDATE x SET c=2 WHERE id=10')[0], false), undefined)
})
test('Named bind parameters skip literals, dollar blocks, casts and comments', () => {
  const sql =
    "SELECT 1; \n  SELECT :city::text, ':skip', $body$:skip$body$, :city, :qty /* :other */ -- :ignore"
  const s = splitSql(sql, 'postgres')[1]
  const params = [
    { name: 'city', value: "苏'州" },
    { name: 'qty', value: 4 },
  ]
  assert.deepEqual(
    s.params.map((p) => p.name),
    ['city', 'city', 'qty'],
  )
  const pg = bindStatement('postgres', s, params)
  assert.deepEqual(pg.values, ["苏'州", 4])
  assert.equal(pg.sql, "SELECT $1::text, ':skip', $body$:skip$body$, $1, $2 /* :other */ -- :ignore")
  const mysql = bindStatement('mysql', splitSql('SELECT :qty, :qty, :city', 'mysql')[0], params)
  assert.equal(mysql.sql, 'SELECT ?, ?, ?')
  assert.deepEqual(mysql.values, [4, 4, "苏'州"])
  assert.throws(() => bindStatement('postgres', s, []), /缺少/)
  assert.match(warning(splitSql('UPDATE note SET text=:where')[0], false)!, /WHERE/)
})
test('identifiers, values and predicates are kept separate', () => {
  const t = obj('order"list', 'table')
  t.columns = [col('id', 'integer', { pk: true }), col('x', 'text')]
  const q = pageSql('postgres', t, {
    table: t.name,
    search: "a%'_",
    filters: [{ column: 'id', op: 'gte', value: '1' }],
    size: 5,
    offset: 10,
  })
  assert.match(q.sql, /FROM "order""list"/)
  assert.equal(q.params[0], "%a!%'!_%")
  assert.ok(!q.sql.includes("a%'_"))
  assert.equal(quote('mysql', 'a`b'), '`a``b`')
  assert.equal(literal('sqlite', "O'Neil"), "'O''Neil'")
  const ch = changeSql('postgres', t, { action: 'update', original: [1, null], values: { x: 'test' } })
  assert.deepEqual(ch.params, ['test', 1])
  assert.equal(ch.sql, 'UPDATE "order""list" SET "x" = $1 WHERE "id" = $2 AND "x" IS NULL')
  assert.throws(() => changeSql('mysql', t, { action: 'delete', values: {} }))
})
