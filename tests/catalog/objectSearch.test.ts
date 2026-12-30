import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import {
  blankProfile,
  hasSchemas,
  isMysql,
  type Catalog,
  type ObjectQuery,
  type ObjectHit,
} from '../../src/shared/model'
import { searchCatalog } from '../../src/shared/catalog/objectSearch'
import { objectSearchSql } from '../../src/server/catalog/objectSearch'
import { validate } from '../../src/server/validation'
import {
  firstPage,
  searchObjectPage,
  type ObjectPage,
  type SearchCursor,
} from '../../src/ui/catalog/objectPages'
import { CatalogReads } from '../../src/ui/catalog/catalogReads'
import { workspace } from '../fixtures/liveWorkspace'

const query: ObjectQuery = { term: 'Id', kind: 'column', exact: false, limit: 5 }
function column(name: string) {
  return { name, type: 'integer', nullable: true, generated: false, default: null, pk: false, auto: false }
}
function match(name: string): ObjectHit {
  return { schema: 'public', table: 't', name, kind: 'column' }
}

test('Object lookup ranks whole names, then prefixes and substrings, and preserves literal dots and wildcards', () => {
  const catalog: Catalog = {
    database: 'demo',
    schema: 'main',
    version: '',
    tables: [
      {
        name: 'a.id_%',
        kind: 'table',
        columns: ['customer_id', 'id_2', 'id'].map(column),
        refs: [],
        indexes: [],
      },
      { name: 'A.id_ab', kind: 'view', columns: [column('ID')], refs: [], indexes: [] },
      { name: 'Id', kind: 'table', columns: [], refs: [], indexes: [] },
    ],
  }
  const all = searchCatalog(catalog, { ...query, kind: 'all', limit: 9 })
  assert.deepEqual(
    all.items.map((h) => h.name),
    ['Id', 'id', 'ID', 'id_2', 'a.id_%', 'A.id_ab', 'customer_id'],
  )
  assert.equal(all.more, false)
  assert.deepEqual(searchCatalog(catalog, { ...query, owner: 'ID_%', limit: 1, offset: 1 }), {
    items: [{ schema: 'main', table: 'a.id_%', name: 'id_2', kind: 'column' }],
    more: true,
  })
  assert.deepEqual(
    searchCatalog(catalog, { ...query, owner: 'a.ID_%', exact: true }).items.map((c) => c.name),
    ['id'],
  )
  assert.deepEqual(searchCatalog(catalog, { ...query, owner: 'a', exact: true }).items, [])
  assert.deepEqual(searchCatalog(catalog, { ...query, schemas: ['hidden'] }).items, [])
  assert.deepEqual(searchCatalog(catalog, { ...query, offset: 4 }), { items: [], more: false })
})

test('Search validates offsets and column owners and binds literals in SQL order on every directory dialect', () => {
  const args = { ...query, owner: "R'_%!", term: "x'_%!", schemas: ["S'1"], offset: 31 }
  const check = (changes: object) =>
    validate('searchObjects', { id: 'source', database: 'base', search: { ...args, ...changes } })
  check({})
  assert.throws(() => validate('searchObjects', { id: 'source', database: 'base' }))
  assert.throws(() =>
    validate('searchObjects', { id: 'source', database: 'base', search: args, host: 'other' }),
  )
  assert.throws(() =>
    validate('pgBrowse', { id: 'source', database: 'base', search: args, matchesOnly: true }),
  )
  for (const changes of [
    { owner: ' ' },
    { owner: 'x\0' },
    { owner: 'a'.repeat(513) },
    { kind: 'all' },
    { kind: 'view' },
    { offset: '3' },
    { offset: -1 },
    { offset: 1.4 },
    { offset: 2147483648 },
  ])
    assert.throws(() => check(changes))
  for (const engine of [
    'duckdb',
    'postgres',
    'cockroachdb',
    'mysql',
    'mariadb',
    'tidb',
    'oceanbase',
    'seekdb',
    'clickhouse',
    'sqlserver',
    'oracle',
  ] as const) {
    const { sql, params } = objectSearchSql(engine, "B'1", args)
    assert.doesNotMatch(sql, /B'1|R'_|S'1|x'_/)
    assert.match(
      sql,
      engine === 'sqlserver' || engine === 'oracle'
        ? /OFFSET 31 ROWS FETCH NEXT 6 ROWS ONLY$/
        : /LIMIT 6 OFFSET 31$/,
    )
    assert.ok(params.some((s) => String(s).includes("R'")))
    assert.equal(params.includes("S'1"), hasSchemas(engine))
    if (isMysql(engine)) {
      assert.deepEqual(params, ["B'1", "%x'!_!%!!%", "%R'!_!%!!%", "x'_%!", "x'!_!%!!%"])
      assert.equal(sql.match(/\?/g)?.length, params.length)
    }
    assert.throws(() => objectSearchSql(engine, 'db', { ...args, offset: 0.5 }))
  }
})

test('Stable database order and page boundaries even when the second and third readers finish first', async () => {
  const names = ['slow', 'fast', 'empty', 'denied', 'large', 'last']
  const counts = [100, 12, 0, 0, 318, 70]
  let live = 0,
    peak = 0
  const events: string[] = []
  const collect = async (start: SearchCursor, serial = false) => {
    let result!: ObjectPage
    await searchObjectPage({
      names,
      start,
      size: 100,
      serial,
      current: () => true,
      stopOnError: () => false,
      progress: (page) => {
        result = page
      },
      read: async (db, offset, limit) => {
        live++
        peak = Math.max(peak, live)
        try {
          await Promise.resolve()
          if (db === 'slow') await tick()
          events.push(db)
          if (db === 'denied') throw Error('denied')
          const n = counts[names.indexOf(db)]
          const items = Array.from({ length: Math.min(n - offset, limit) }, (_, i) =>
            match(String(i + offset)),
          )
          return { items, more: offset + items.length < n }
        } finally {
          live--
        }
      },
    })
    return result
  }
  const rows: string[] = []
  const errors: string[] = []
  let start: SearchCursor | undefined = firstPage
  while (start) {
    const result = await collect(start)
    assert.equal(result.current, undefined)
    assert.equal(result.items.length, 100)
    rows.push(...result.items.map((h) => h.database + '.' + h.name))
    errors.push(...result.errors.map((e) => e.database))
    start = result.next
    assert.ok(rows.length <= 500)
  }
  assert.deepEqual(
    rows,
    names.flatMap((name, i) => Array.from({ length: counts[i] }, (_, j) => name + '.' + j)),
  )
  assert.deepEqual(errors, ['denied'])
  assert.equal(peak, 3)
  assert.deepEqual(events.slice(0, 3), ['fast', 'empty', 'slow'])
  peak = 0
  const first = await collect(firstPage, true)
  assert.equal(peak, 1)
  assert.deepEqual(first.next, { index: 1, offset: 0 })
})

test('Stopped or superseded searches never start queued catalog reads or publish late results', async () => {
  const queue = new CatalogReads()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const occupied = Array.from({ length: 4 }, (_, i) => queue.run('tree', 'db' + i, () => gate))
  let open = true
  let sent = 0
  const pages: ObjectPage[] = []
  const task = searchObjectPage({
    names: ['a', 'b', 'c', 'd', 'e'],
    start: firstPage,
    size: 10,
    serial: false,
    current: () => open,
    stopOnError: () => false,
    progress: (page) => pages.push(page),
    read: (db) => Promise.reject(Error(db)),
  })
  open = false
  await task
  assert.equal(pages.length, 1)
  open = true
  const queued = searchObjectPage({
    names: ['a', 'b', 'c', 'd', 'e'],
    start: firstPage,
    size: 10,
    serial: false,
    current: () => open,
    stopOnError: () => false,
    progress: (page) => pages.push(page),
    read: (db, _offset, _limit, active) =>
      queue.run('s', db, async () => {
        if (active()) sent++
        return { items: [match(db)], more: false }
      }),
  })
  open = false
  release()
  await Promise.all([queued, ...occupied])
  assert.equal(sent, 0)
  assert.equal(pages.length, 2)
  assert.deepEqual(
    pages.map((p) => p.current),
    ['a', 'a'],
  )
})

test('Stopping on a changed source keeps valid results and ignores errors from later prefetched databases', async () => {
  let result!: ObjectPage
  await searchObjectPage({
    names: ['one', 'changed', 'later', 'last', 'never'],
    start: firstPage,
    size: 30,
    serial: false,
    current: () => true,
    stopOnError: () => true,
    progress: (page) => {
      result = page
    },
    read: async (db) => {
      if (db !== 'one') throw Error(db)
      return { items: [match(db)], more: false }
    },
  })
  assert.equal(result.stopped, true)
  assert.equal(result.next, undefined)
  assert.equal(result.checked, 1)
  assert.deepEqual(
    result.items.map((h) => h.database),
    ['one'],
  )
  assert.deepEqual(
    result.errors.map((h) => h.database),
    ['changed'],
  )
})

test('DuckDB searches past 300 fields in a quoted schema without leaking a hidden schema or changing the current one', async (t) => {
  const { run, close } = workspace()
  t.after(close)
  const { id, database } = await run('save', {
    profile: { ...blankProfile('duckdb'), file: 'pages.duckdb' },
    create: true,
  })
  await run('connect', { id })
  const exec = async (sql: string) => {
    const out = await run('execute', { id, sql, approved: true, maxRows: 5 })
    for (const r of out.results) assert.ifError(r.error)
    return out.results.at(-1)!.rows
  }
  const schema = "O'Reilly.Data",
    owner = 'users_%!'
  const columns = Array.from({ length: 319 }, (_, i) => 'id_' + String(i).padStart(3, '0'))
  await exec(`CREATE SCHEMA "${schema}";
    CREATE TABLE "${schema}"."${owner}"(last_id INT,${columns.map((n) => n + ' INT').join(',')},id INT);
    CREATE TABLE "${schema}"."users_AB!"(id INT);
    CREATE TABLE "${owner}"(hidden_id INT)`)
  const names: string[] = []
  for (let offset = 0; offset <= 300; offset += 100) {
    const matches = await run('searchObjects', {
      id,
      database,
      search: { ...query, owner: 'USERS_%!', schemas: [schema], offset, limit: 100 },
    })
    assert.ok(matches)
    assert.ok(matches.items.every((h) => h.table === owner && h.schema === schema))
    names.push(...matches.items.map((h) => h.name))
    assert.equal(matches.more, offset < 300)
  }
  assert.deepEqual(names, ['id', ...columns, 'last_id'])
  assert.deepEqual(await exec('SELECT current_schema()'), [['main']])
})
