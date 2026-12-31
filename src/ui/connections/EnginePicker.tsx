import { tr } from '../../shared/i18n'
import { useState } from 'react'
import { Check, Search, LockKeyhole, FileCode2 } from 'lucide-react'
import { engines, engineNames, isFileEngine, queryOnly, type Engine } from '../../shared/model'
import { cx, EngineIcon } from '../primitives'

const groups = () =>
  [
    tr('关系数据库'),
    tr('本地文件'),
    tr('分布式 SQL'),
    tr('分析与时序'),
    tr('键值、文档与图'),
    tr('搜索引擎'),
  ] as const
type Guide = [group: ReturnType<typeof groups>[number], description: string, aliases?: string]
function guides(): Record<Engine, Guide> {
  return {
    firebird: [tr('关系数据库'), tr('SQL 查询、执行计划、表格编辑与事务'), 'fb fdb'],
    mysql: [tr('关系数据库'), tr('SQL 查询、表设计、事务与数据传输')],
    mariadb: [tr('关系数据库'), tr('SQL 查询、数据编辑、事务与备份')],
    postgres: [tr('关系数据库'), tr('多架构、SQL 查询、数据编辑与执行计划'), 'pg postgresql'],
    sqlserver: [tr('关系数据库'), tr('T-SQL 查询、架构浏览、数据编辑与执行计划'), 'mssql microsoft'],
    oracle: [tr('关系数据库'), tr('服务名直连、架构浏览、SQL 查询与数据编辑'), 'oracledb'],
    sqlite: [tr('本地文件'), tr('打开或新建本地文件，支持编辑、备份与还原'), 'db sqlite3'],
    duckdb: [tr('本地文件'), tr('本地分析、SQL 查询、导入与备份')],
    tidb: [tr('分布式 SQL'), tr('MySQL 兼容连接、数据编辑与执行计划')],
    cockroachdb: [tr('分布式 SQL'), tr('多架构、SQL 查询、数据编辑与执行计划'), 'crdb'],
    oceanbase: [tr('分布式 SQL'), tr('MySQL 模式租户、SQL 查询与数据编辑'), 'ob'],
    seekdb: [tr('分布式 SQL'), tr('MySQL 协议、向量字段与数据编辑')],
    clickhouse: [tr('分析与时序'), tr('HTTP 接口、分析查询、计划与导出'), 'ch'],
    prometheus: [
      tr('分析与时序'),
      tr('PromQL、标签筛选、趋势图与导出'),
      'prom promql metrics monitoring 监控 指标',
    ],
    questdb: [tr('分析与时序'), tr('PGWire 时序查询、时间分区、执行计划与导出'), 'qdb timeseries'],
    redis: [tr('键值、文档与图'), tr('单机键扫描、类型、值和过期时间'), 'cache 缓存'],
    mongodb: [tr('键值、文档与图'), tr('集合、条件查询、索引与文档导出'), 'mongo'],
    neo4j: [tr('键值、文档与图'), tr('Bolt 直连、Cypher 查询与关系图探索'), 'graph 图数据库'],
    elasticsearch: [tr('搜索引擎'), tr('索引映射、全文搜索、查询 DSL 与 JSON 导出'), 'es elastic'],
    opensearch: [tr('搜索引擎'), tr('索引映射、全文搜索、查询 DSL 与 JSON 导出'), 'os'],
  }
}
export function EnginePicker({
  value,
  onChange,
  filesOnly,
}: {
  value: Engine
  onChange: (e: Engine) => void
  filesOnly?: boolean
}) {
  const choices = filesOnly ? engines.filter(isFileEngine) : engines
  const guide = guides()
  const [term, setTerm] = useState('')
  const needle = term.trim().toLowerCase()
  const exact = choices.filter((e) =>
    [e, engineNames[e].toLowerCase(), ...(guide[e][2]?.split(' ') || [])].includes(needle),
  )
  const matches = exact.length
    ? exact
    : choices.filter((e) => [engineNames[e], ...guide[e]].join(' ').toLowerCase().includes(needle))
  const count = matches.length
  return (
    <aside className="engine-picker">
      <label>
        <Search size={15} />
        <input
          type="search"
          placeholder={tr('搜索数据库')}
          aria-label={tr('搜索数据库类型')}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length) {
              e.preventDefault()
              onChange(matches[0])
            }
          }}
        />
      </label>
      <div className="engine-list" aria-label={tr('数据库类型 · {0}', count)}>
        {groups().map((group) => {
          const items = matches.filter((e) => guide[e][0] === group)
          if (!items.length) return null
          return (
            <section key={group}>
              <div className="engine-category">{group}</div>
              {items.map((engine) => (
                <button
                  type="button"
                  key={engine}
                  aria-pressed={value === engine}
                  aria-label={engineNames[engine]}
                  className={cx('engine-option', value === engine && 'active')}
                  onClick={() => onChange(engine)}
                >
                  <EngineIcon engine={engine} size={18} />
                  <span>{engineNames[engine]}</span>
                  {value === engine && <Check size={14} />}
                </button>
              ))}
            </section>
          )
        })}
        {!matches.length && <small>{tr('没有匹配的类型')}</small>}
      </div>
    </aside>
  )
}
export function EngineDetails({ engine }: { engine: Engine }) {
  const read = queryOnly(engine)
  return (
    <div className="engine-details">
      <div className="engine-logo">
        <EngineIcon engine={engine} size={28} />
      </div>
      <div className="grow">
        <strong>{tr('{0} 连接', engineNames[engine])}</strong>
        <small>{guides()[engine][1]}</small>
      </div>
      <span className={cx('engine-mode', read && 'readonly')}>
        {read ? <LockKeyhole size={12} /> : <FileCode2 size={13} />}
        {read ? tr('仅查询') : tr('支持读写')}
      </span>
    </div>
  )
}
