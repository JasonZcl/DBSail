import { tr, language } from '../shared/i18n'
import { useEffect } from 'react'
import {
  BookKey,
  CircleAlert,
  Code2,
  Copy,
  Database,
  FileCode2,
  Link2,
  ListTree,
  Network,
  PencilRuler,
  RefreshCw,
  SquareTerminal,
  Table2,
  TableProperties,
  Waypoints,
  type LucideIcon,
} from 'lucide-react'
import { call, message } from './api'
import { Button, cx, Empty, IconButton, Spinner } from './primitives'
import {
  copyText,
  openModal,
  patchTab,
  profileBy,
  toast,
  useApp,
  type TableSection,
  type TableTab,
} from './state'
import { connect, job, loadTable, openER, openSql, openTable, refresh, selectFrom } from './workbench'
import { SourcePicker, TxButtons } from './QueryPane'
import DataGrid, { TypeIcon } from './DataGrid'
import type { Table } from '../shared/model'

export function MetaTable({ headers, rows }: { headers: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="meta-scroll">
      <table className="meta-table">
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c == null || c === '' ? <span className="muted">—</span> : c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
const Sections: { key: TableSection; text: string; icon: LucideIcon }[] = [
  {
    key: 'rows',
    get text() {
      return tr('数据')
    },
    icon: Table2,
  },
  {
    key: 'columns',
    get text() {
      return tr('结构')
    },
    icon: TableProperties,
  },
  {
    key: 'indexes',
    get text() {
      return tr('索引')
    },
    icon: ListTree,
  },
  {
    key: 'relations',
    get text() {
      return tr('外键')
    },
    icon: Link2,
  },
  { key: 'ddl', text: 'DDL', icon: Code2 },
]
function Meta({ tab, table }: { tab: TableTab; table: Table }) {
  const id = tab.profile
  const cat = useApp((s) => s.catalogs[id])
  const p = profileBy(id)!
  useEffect(() => {
    if (tab.section !== 'ddl' || tab.ddl !== undefined) return
    let alive = true
    void job(id, tr('读取 DDL'), () => call('ddl', { id, table: table.name }))
      .then((ddl) => {
        if (alive) patchTab(tab.id, { ddl })
      })
      .catch((e) => {
        if (alive) patchTab(tab.id, { error: message(e) })
      })
    return () => {
      alive = false
    }
  }, [tab.id, tab.section, tab.ddl, table.name, id])
  if (tab.section === 'ddl')
    return tab.ddl === undefined ? (
      <Spinner />
    ) : (
      <>
        <div className="toolbar secondary">
          <span className="muted">
            {p.engine === 'postgres' || (['sqlserver', 'oracle'].includes(p.engine) && table.kind === 'table')
              ? tr('根据目录生成的结构参考，请核对约束、索引与依赖项')
              : tr('对象定义')}
          </span>
          <span className="grow" />
          <Button small tone="ghost" icon={Copy} onClick={() => copyText(tab.ddl!)}>
            {tr('复制 DDL')}
          </Button>
          <Button
            small
            tone="ghost"
            icon={FileCode2}
            onClick={() => openSql(tab.ddl!, id, table.name + '-ddl.sql')}
          >
            {tr('在编辑器中打开')}
          </Button>
        </div>
        <pre className="ddl-code">{tab.ddl}</pre>
      </>
    )
  if (tab.section === 'columns')
    return (
      <>
        <div className="toolbar secondary">
          <span className="muted">
            {table.name}　{table.columns.length} {tr('列 · ')}
            {table.columns.filter((c) => c.pk).length} {tr('个主键字段')}
          </span>
          <span className="grow" />
          <Button
            small
            icon={PencilRuler}
            onClick={() => openModal({ kind: 'designer', profile: id, table: table.name })}
            disabled={p.readOnly || table.kind === 'view'}
          >
            {tr('修改表结构')}
          </Button>
        </div>
        <MetaTable
          headers={['#', tr('列名'), tr('类型'), tr('允许 NULL'), tr('默认值'), tr('属性'), tr('备注')]}
          rows={table.columns.map((c, i) => [
            i + 1,
            <div className="row">
              <TypeIcon f={c} />
              <b>{c.name}</b>
            </div>,
            <code>{c.type}</code>,
            c.nullable ? tr('是') : tr('否'),
            c.default,
            [
              c.pk ? tr('主键') : '',
              c.auto ? tr('自动编号') : '',
              c.generated ? tr('生成列') : '',
              table.refs.some((r) => r.column === c.name) ? tr('外键') : '',
            ]
              .filter(Boolean)
              .join(' · '),
            c.comment,
          ])}
        />
      </>
    )
  if (tab.section === 'indexes')
    return table.indexes.length ? (
      <MetaTable
        headers={[tr('索引名'), tr(language() === 'en' ? '列选择' : '列'), tr('类型'), tr('唯一')]}
        rows={table.indexes.map((idx) => [
          idx.name,
          idx.columns.join(', '),
          idx.primary ? tr('主键') : idx.unique ? tr('唯一索引') : tr('普通索引'),
          idx.unique ? tr('是') : tr('否'),
        ])}
      />
    ) : (
      <Empty icon={BookKey} title={tr('没有独立索引')} description={tr('主键字段可在结构页查看。')} />
    )
  const inbound = cat.tables.flatMap((t) =>
    t.refs.filter((r) => r.table === table.name).map((r) => ({ from: t.name, ...r })),
  )
  const all = [...table.refs.map((r) => ({ from: table.name, ...r })), ...inbound]
  return (
    <>
      <div className="toolbar secondary">
        <span className="muted">
          {table.refs.length} {tr('个引用 · ')}
          {inbound.length} {tr('个被引用')}
        </span>
        <span className="grow" />
        <Button small icon={Network} onClick={() => openER(id, table.name)}>
          {tr('查看关系图')}
        </Button>
      </div>
      {all.length ? (
        <MetaTable
          headers={[tr('约束'), tr('来源表'), tr('来源列'), tr('引用表'), tr('引用列')]}
          rows={all.map((r) => [
            r.name,
            <button className="link" onClick={() => openTable(id, r.from, 'columns')}>
              {r.from}
            </button>,
            r.column,
            <button className="link" onClick={() => openTable(id, r.table, 'columns')}>
              {r.table}
            </button>,
            r.target,
          ])}
        />
      ) : (
        <Empty icon={Link2} title={tr('此表没有外键关联')} />
      )}
    </>
  )
}
export function TablePane({ tab }: { tab: TableTab }) {
  const id = tab.profile,
    p = profileBy(id)!
  const cat = useApp((s) => s.catalogs[id]),
    busy = useApp((s) => s.jobs[id])
  const t = cat?.tables.find((t) => t.name === tab.table)
  const mismatched =
    tab.page &&
    t &&
    (tab.page.fields.length !== t.columns.length ||
      tab.page.fields.some((f, i) => f.name !== t.columns[i].name || f.type !== t.columns[i].type))
  const section = (key: TableSection) => {
    patchTab(tab.id, { section: key, error: undefined })
  }
  useEffect(() => {
    if (tab.section === 'rows' && !tab.page && t && !busy && !tab.error) void loadTable(tab)
  }, [tab.id, tab.section, tab.page, t, busy, tab.error])
  async function reload() {
    if (!(await refresh(id, true))) return
    patchTab(tab.id, { error: undefined, ddl: undefined })
    if (tab.section === 'rows') await loadTable(tab)
    else toast(tr('对象信息已刷新'))
  }
  return (
    <div className="table-pane">
      <div className="toolbar table-tools">
        <SourcePicker p={p} />
        <span className="sep" />
        <Button small tone="ghost" icon={SquareTerminal} onClick={() => selectFrom(id, tab.table)}>
          {tr('查询')}
        </Button>
        <Button small tone="ghost" icon={Waypoints} onClick={() => openER(id, tab.table)}>
          {tr('关系图')}
        </Button>
        <span className="grow" />
        <TxButtons p={p} />
        <IconButton icon={RefreshCw} disabled={!!busy} title={tr('刷新结构与数据')} onClick={reload} />
      </div>
      <div className="sub-tabs">
        {Sections.map(({ key, text, icon: Icon }) => (
          <button className={cx(tab.section === key && 'active')} key={key} onClick={() => section(key)}>
            <Icon size={15} />
            {text}
          </button>
        ))}
      </div>
      {tab.error ? (
        <Empty title={tr('加载失败')} icon={CircleAlert} description={tab.error}>
          <Button onClick={reload}>{tr('重试')}</Button>
        </Empty>
      ) : !cat ? (
        <Empty icon={Database} title={tr('尚未连接')}>
          <Button onClick={() => connect(id)}>{tr('连接数据库')}</Button>
        </Empty>
      ) : !t ? (
        <Empty title={tr('找不到该对象')} description={tr('此表可能已重命名或删除。')}>
          <Button onClick={reload}>{tr('刷新结构')}</Button>
        </Empty>
      ) : mismatched && tab.section === 'rows' ? (
        <Empty
          title={tr('表结构已变更')}
          description={tr('现有数据已过期。请检查暂存的更改，刷新后再继续。')}
        >
          <Button onClick={reload}>{tr('重新加载')}</Button>
        </Empty>
      ) : tab.section === 'rows' ? (
        tab.page ? (
          <DataGrid tab={tab} profile={id} name={tab.table} grid={tab.page} />
        ) : (
          <Spinner />
        )
      ) : (
        <Meta tab={tab} table={t} />
      )}
      {busy && <div className="loading-line" />}
    </div>
  )
}
