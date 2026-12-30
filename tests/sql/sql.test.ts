import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bindStatement,
  currentStatement,
  isRead,
  literal,
  pageSql,
  quote,
  splitSql,
  verb,
  warning,
  changeSql,
} from '../../src/shared/sql/statements'
import { obj, col } from '../../src/server/drivers/base'
import { blankProfile, engines, engineNames } from '../../src/shared/model'
import { copyColumns } from '../../src/shared/data/copy'
import { createSql, newColumn, alterSql } from '../../src/shared/catalog/design'
import { hasNativeDump } from '../../src/shared/data/backup'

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
test('Read-only checks include executed plans, output files and engine-specific comments', () => {
  for (const engine of engines) {
    assert.equal(isRead(splitSql("SELECT 'INTO' AS label /* DELETE */", engine)[0]), true)
    // These engines use dedicated plan requests rather than EXPLAIN SELECT.
    assert.equal(
      isRead(splitSql('EXPLAIN SELECT 42', engine)[0]),
      engine !== 'sqlserver' && engine !== 'oracle' && engine !== 'firebird',
    )
    assert.equal(isRead(splitSql('EXPLAIN ANALYZE DELETE FROM t', engine)[0]), false)
    assert.equal(isRead(splitSql('EXPLAIN (ANALYZE) INSERT INTO t VALUES (1)', engine)[0]), false)
    assert.equal(isRead(splitSql("SELECT 42 INTO OUTFILE 'test.csv'", engine)[0]), false)
  }
  for (const [engine, directive] of [
    ['mysql', '!'],
    ['mariadb', 'M!'],
    ['tidb', 'T!'],
  ] as const) {
    const statement = splitSql('SELECT 1 /*' + directive + ' + 1 */', engine)[0]
    assert.equal(isRead(statement), false)
    assert.ok(warning(statement, false))
  }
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

test('New engine defaults, design capabilities and copy targets are explicit', () => {
  assert.equal(new Set(engines).size, engines.length)
  for (const engine of engines) {
    const p = blankProfile(engine)
    assert.ok(engineNames[engine])
    assert.equal(hasNativeDump(engine), ['mysql', 'mariadb', 'postgres'].includes(engine))
    assert.equal(
      p.readOnly,
      [
        'clickhouse',
        'redis',
        'mongodb',
        'questdb',
        'elasticsearch',
        'opensearch',
        'neo4j',
        'prometheus',
      ].includes(engine),
    )
  }
  const duck = blankProfile('duckdb')
  assert.equal(duck.port, 0)
  assert.equal(duck.host, '')
  assert.equal(duck.schema, 'main')
  const cr = blankProfile('cockroachdb')
  assert.equal(cr.port, 26257)
  assert.equal(cr.database, 'defaultdb')
  assert.equal(cr.schema, 'public')
  assert.equal(blankProfile('tidb').port, 4000)
  assert.equal(blankProfile('clickhouse').port, 8123)
  const create = (e: (typeof engines)[number]) => createSql(e, 'sample', [newColumn(e, true)])
  assert.match(create('tidb'), /AUTO_INCREMENT.*\n.*PRIMARY KEY/s)
  for (const e of ['oceanbase', 'seekdb'] as const) {
    assert.equal(blankProfile(e).port, 2881)
    assert.match(create(e), /AUTO_INCREMENT.*PRIMARY KEY/s)
    assert.doesNotMatch(create(e), /ENGINE=InnoDB/)
    const s = splitSql("SELECT :param, :param, ':not', `a;b` # comment;", e)
    assert.equal(s.length, 1)
    assert.deepEqual(bindStatement(e, s[0], [{ name: 'param', value: '中文' }]).values, ['中文', '中文'])
  }
  assert.match(create('cockroachdb'), /AS IDENTITY/)
  assert.match(create('duckdb'), /PRIMARY KEY/)
  assert.doesNotMatch(create('duckdb'), /IDENTITY|AUTO/)
  assert.throws(() => create('clickhouse'), /只读/)
  assert.throws(
    () =>
      alterSql('duckdb', 'a', 'add', { ...newColumn('duckdb'), required: true, name: 's' }, [], '', false),
    /非空/,
  )
  const source = [
    'UInt64',
    'Int128',
    'Nullable(Decimal(30, 10))',
    'LowCardinality(Nullable(String))',
    'UInt32',
    'DateTime64(6)',
    'INTEGER[]',
  ].map((type, i) => col('c' + i, type))
  assert.deepEqual(
    copyColumns('duckdb', source, 'clickhouse').map((c) => c.type),
    ['DECIMAL(20,0)', 'TEXT', 'DECIMAL(30,10)', 'TEXT', 'BIGINT', 'TEXT', 'TEXT'],
  )
  assert.deepEqual(
    copyColumns('sqlite', source, 'clickhouse').map((c) => c.type),
    ['TEXT', 'TEXT', 'TEXT', 'TEXT', 'INTEGER', 'TEXT', 'TEXT'],
  )
})

test('Extended SQL dialects bind typed parameters without interpreting casts, comments or dollar strings', () => {
  const parameters = [
    { name: 'v', value: "A';B" },
    { name: 'n', value: 7 },
    { name: 'b', value: false },
    { name: 'nil', value: null },
  ]
  for (const engine of ['cockroachdb', 'duckdb'] as const) {
    const statements = splitSql(
      'SELECT :v, :v::TEXT, :n, :b, :nil, $d$:skip;$d$; /* a /* ; */ b */ SELECT 2;',
      engine,
    )
    assert.equal(statements.length, 2)
    const result = bindStatement(engine, statements[0], parameters)
    assert.deepEqual(result.values, ["A';B", 7, false, null])
    assert.equal(
      result.sql,
      engine === 'duckdb'
        ? 'SELECT $1, $1::TEXT, $2, $3, $4, $d$:skip;$d$'
        : 'SELECT CAST($1 AS STRING), CAST($1 AS STRING)::TEXT, CAST($2 AS INT8), CAST($3 AS BOOL), CAST($4 AS STRING), $d$:skip;$d$',
    )
  }
  const ti = splitSql("SELECT :v, :v, ':no;' # :no;\n; /*T! SELECT 2 */;", 'tidb')
  assert.equal(ti.length, 2)
  assert.deepEqual(bindStatement('tidb', ti[0], parameters).values, ["A';B", "A';B"])
  assert.ok(warning(ti[1], false))
  const ch = splitSql("SELECT :v, :n, :nil, :b, :v, 'a\\';:no', $$:no;$$; # a;\nSELECT 2", 'clickhouse')
  assert.equal(ch.length, 2)
  assert.deepEqual(bindStatement('clickhouse', ch[0], parameters).values, ["A';B", 7, null, false])
  assert.equal(quote('clickhouse', 'x\\"y'), '"x\\\\""y"')
  assert.equal(literal('clickhouse', "a\\b'"), "'a\\\\b'''")
  const t = obj('orders', 'table')
  t.columns = [col('name', 'LowCardinality(String)'), col('id', 'UInt64')]
  const page = pageSql('clickhouse', t, {
    table: t.name,
    search: 'a_!',
    offset: 10,
    size: 10,
    filters: [{ column: 'name', op: 'starts', value: 'x%' }],
  })
  assert.match(page.sql, /positionCaseInsensitiveUTF8\(toString\("name"\), \{dbsail_3:String\}\) = 1/)
  assert.deepEqual(page.params, ['a_!', 'a_!', 'x%'])
})

test('write CTEs and analyzed write plans are not silently treated as ordinary queries', () => {
  const sql =
    'WITH moved AS ( /* safe to format */ DELETE FROM orders WHERE archived RETURNING id ) SELECT id FROM moved'
  for (const engine of ['postgres', 'cockroachdb'] as const) {
    for (const text of [
      sql,
      'EXPLAIN (ANALYZE TRUE) ' + sql,
      'WITH first AS (SELECT 42), updated AS (\nUPDATE t SET v=2 RETURNING *) SELECT * FROM updated',
    ]) {
      const s = splitSql(text, engine)[0]
      assert.equal(isRead(s), false)
      assert.match(warning(s, false)!, /WITH/)
    }
    const next = splitSql(
      sql + '; WITH x AS (SELECT $$DELETE$$, :update, name, "UPDATE" FROM orders) SELECT * FROM x;',
      engine,
    )[1]
    assert.equal(isRead(next), true)
    assert.equal(warning(next, false), undefined)
  }
  assert.ok(warning(splitSql('EXPLAIN (ANALYZE) DELETE FROM t WHERE id = 1', 'postgres')[0], false))
  assert.ok(warning(splitSql('SELECT 1\nDELETE FROM t', 'sqlserver')[0], false))
})
test('recognize constant WHERE predicates, without alarming on parameterized or narrowed queries', () => {
  for (const predicate of [
    'TRUE',
    '(TRUE)',
    '1 = 1',
    '( 0 = 0 ) RETURNING id',
    '1=1 OR id=2',
    'TRUE LIMIT 5',
  ]) {
    assert.match(warning(splitSql('DELETE FROM t WHERE ' + predicate)[0], false)!, /WHERE/)
  }
  for (const predicate of [
    'id=1',
    '1=1 AND id=2',
    '(TRUE) AND id=:id',
    '1=10',
    '1=1.2',
    '(1=1 AND id=1)',
    'x IN (SELECT id FROM t WHERE TRUE)',
    "name='WHERE 1=1'",
    'TRUE' + ' '.repeat(60000) + 'AND id=3',
  ]) {
    assert.equal(warning(splitSql('UPDATE t SET cost = 42 WHERE ' + predicate)[0], false), undefined)
  }
})
