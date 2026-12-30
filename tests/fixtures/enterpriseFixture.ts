// Exercise the real metadata mapping and target dispatch without opening a
// vendor connection. The fixture implements the catalog reads used by tests.
import assert from 'node:assert/strict'
import { Session } from '../../src/server/session'
import { EMPTY } from '../../src/server/drivers/base'
import type { Profile, Output } from '../../src/shared/model'
export function simulatedDirectory(p: Profile) {
  const engine = p.engine
  const session = new Session(p)
  const lookups: string[] = []
  const schema = "Sales.2026'中文"
  const mssql = engine === 'sqlserver'
  let limited = false
  session.db.query = async (sql, params = [], limit) => {
    assert.doesNotMatch(sql, /Sales\.2026|ALTER SESSION|\bUSE\b/i)
    const result = EMPTY()
    if (sql.includes('FROM sys.databases')) {
      if (limited) throw Object.assign(new Error('permission denied'), { number: 229 })
      result.rows = [['catalog'], ['reports']]
    } else if (sql.includes('COUNT(CASE'))
      result.rows = [
        ['Home', 1, 0],
        [schema, 1, 1],
      ]
    else if (sql.includes('ns,rel,obj,typ FROM')) {
      assert.deepEqual(params, ['Inventory', 'view', schema])
      assert.ok(limit === 6 || limit === 101)
      if (mssql) assert.ok(sql.startsWith('SELECT TOP (' + limit + ') '))
      else {
        assert.match(sql, /MATERIALIZED VIEW/)
        assert.ok(sql.endsWith('FETCH FIRST ' + limit + ' ROWS ONLY'))
      }
      result.rows = [[schema, 'Inventory', 'Inventory', 'view']]
    } else if (
      sql.includes('SELECT o.name,o.type,') ||
      sql.includes('SELECT table_name,table_type,comments')
    ) {
      lookups.push(String(params[0]))
      result.rows = [['Accounts', mssql ? 'U' : 'TABLE', null]]
      if (params[0] === schema) result.rows.push(['Inventory', mssql ? 'V' : 'VIEW', null])
    } else if (sql.includes('FROM all_tab_cols c ') || sql.includes('SELECT o.name,c.name,t.name')) {
      const names = params[0] === schema ? ['Accounts', 'Inventory'] : ['Accounts']
      result.rows = names.map((name) =>
        mssql
          ? [name, 'id', 'int', 4, 10, 0, false, false, false, 0, null, null]
          : [name, 'id', 'NUMBER', 10, 0, 22, 0, null, 'N', 'NO', 'NO', null, null, null],
      )
    } else assert.ok(params.length && ['Home', schema].includes(String(params[0])))
    return result
  }
  const browse = (opts: object) =>
    session.dispatch(
      'pgBrowse',
      { id: p.id, database: p.database, ...opts },
      async () => [],
      () => {},
    ) as Promise<Output<'pgBrowse'>>

  return {
    session,
    lookups,
    schema,
    mssql,
    browse,
    denyListing() {
      limited = true
    },
  }
}
