import { tr } from '../i18n'
import { engineNames, type Catalog, type Engine, type Table, type Grid, type Browse } from '../model'
import { isBinary } from '../sql/statements'

export function columnProblem(t: Table) {
  return (
    tr('未能读取「{0}」的字段，请检查对象依赖或访问权限。', t.name) +
    (typeof t.columnError === 'string' ? ' ' + t.columnError : '')
  )
}

export interface ValueMatch {
  rows: { key: string; column: string; value: string }[]
  more: boolean
}
export function valueScope(text: string, column?: string): Pick<Browse, 'search' | 'filters' | 'offset'> {
  return {
    search: column ? '' : text,
    filters: column ? [{ column, op: 'contains', value: text }] : [],
    offset: 0,
  }
}
export const valueFields = (t: Table, column?: string) =>
  t.columns.filter((c) => !isBinary(c.type) && (!column || c.name === column))

// Keep samples bounded and avoid sending the other columns of each record
// back to a browser. The engine may use a different case or accent collation.
export function summarizeMatches(grid: Grid, table: Table, columns: string[], text: string): ValueMatch {
  const keys = table.columns
    .filter((c) => c.pk)
    .map((c) => [c.name, columns.indexOf(c.name)] as const)
    .filter(([, i]) => i >= 0)
  const term = text.toLowerCase()
  return {
    more: grid.more || grid.rows.length > 10,
    rows: grid.rows.slice(0, 10).map((row) => {
      const key = keys
        .slice(0, 4)
        .map(([name, i]) => name + '=' + String(row[i]).slice(0, 56))
        .join(' · ')
      for (let i = 0; i < columns.length; i++) {
        if (row[i] == null) continue
        const str = String(row[i])
        const pos = str.toLowerCase().indexOf(term)
        if (pos < 0) continue
        const from = Math.max(0, pos - 45),
          end = pos + Math.min(term.length, 200) + 85
        return {
          key,
          column: columns[i],
          value: (from ? '…' : '') + str.slice(from, end) + (str.length > end ? '…' : ''),
        }
      }
      return { key, column: '', value: tr('数据库匹配，请打开表查看') }
    }),
  }
}

const labels = () => [
  tr('表名'),
  tr('对象类型'),
  tr('表注释'),
  tr('序号'),
  tr('字段'),
  tr('类型'),
  tr('主键'),
  tr('允许空值'),
  tr('默认值'),
  tr('生成方式'),
  tr('索引'),
  tr('外键'),
  tr('字段注释'),
]
function describe(t: Table) {
  const indexes = new Map<string, string[]>()
  for (const i of t.indexes)
    for (const name of i.columns) {
      if (!indexes.has(name)) indexes.set(name, [])
      indexes
        .get(name)!
        .push(
          (i.primary ? tr('主键 ') : i.unique ? tr('唯一 ') : '') +
            i.name +
            ' (' +
            i.columns.join(', ') +
            ')',
        )
    }
  return t.columns.map((c, i) => [
    t.name,
    t.kind === 'view' ? tr('视图') : tr('表'),
    t.comment ?? '',
    String(i + 1),
    c.name,
    c.type,
    c.pk ? tr('是') : '',
    c.nullable ? tr('是') : tr('否'),
    c.default ?? '',
    c.generated ? tr('生成列') : c.auto ? tr('自增') : '',
    (indexes.get(c.name) || []).join('；'),
    t.refs
      .filter((r) => r.column === c.name)
      .map((r) => r.table + '.' + r.target)
      .join('；'),
    c.comment ?? '',
  ])
}
export function dictionaryRows(tables: Table[]) {
  return { columns: labels(), rows: tables.flatMap(describe) }
}
const escape = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/([\\|`*_\[\]])/g, '\\$1')
    .replace(/\r\n?|\n/g, '<br>')
const line = (cells: string[]) => '| ' + cells.map(escape).join(' | ') + ' |'
export function dictionaryText(engine: Engine, catalog: Catalog, tables: Table[]) {
  const location = [catalog.database, catalog.schema].filter(Boolean).map(escape).join(' / ')
  const lines = [
    '# ' + location + tr(' 数据字典'),
    '',
    engineNames[engine] +
      ' · ' +
      tables.length +
      tr(' 个对象 · ') +
      tables.reduce((n, t) => n + t.columns.length, 0) +
      tr(' 个字段'),
    '',
  ]
  for (const table of tables) {
    lines.push('## ' + escape(table.name) + (table.kind === 'view' ? tr('（视图）') : ''), '')
    if (table.comment) lines.push(escape(table.comment), '')
    lines.push(
      line(labels().slice(3)),
      line(
        labels()
          .slice(3)
          .map(() => '---'),
      ),
    )
    for (const row of describe(table)) lines.push(line(row.slice(3)))
    lines.push('')
    if (table.refs.length) {
      lines.push(
        tr('**外键关系**'),
        '',
        ...table.refs.map((r) => '- ' + escape(r.column) + ' → ' + escape(r.table + '.' + r.target)),
        '',
      )
    }
  }
  return lines.join('\n')
}
