import { hasSchemas, isNonSql } from '../../shared/model'
import { validRedisDatabase } from '../../shared/explore/redis'
import { useEffect, useState } from 'react'
import { Database, Layers, RefreshCw, SquareTerminal, Search } from 'lucide-react'
import { tr } from '../../shared/i18n'
import type { SchemaSummary, Profile } from '../../shared/model'
import { targetId, sourceId } from '../../shared/connections/connectionScope'
import { message } from '../api'
import { setVisibility, loadBranch } from '../catalog/catalogTree'
import { dismiss, get, profileBy, useApp } from '../state'
import { Button, Field, IconButton, Modal } from '../primitives'
import { openConnectedQuery, switchSource } from '../workbench'
export function schemaCounts(s: SchemaSummary) {
  if (s.unloaded) return tr('展开后读取对象')
  return [
    s.tables === 1 ? tr('1 张表') : tr('{0} 张表', s.tables),
    s.views === 1 ? tr('1 个视图') : tr('{0} 个视图', s.views),
  ].join(' · ')
}

export function SchemaOptions({ stats }: { stats: SchemaSummary[] }) {
  return stats.map((s) => (
    <option key={s.name} value={s.name}>
      {s.name} · {schemaCounts(s)}
    </option>
  ))
}

export function SchemaHint({
  stats,
  schema,
  choose,
  disabled,
}: {
  stats: SchemaSummary[]
  schema: string
  choose: (name: string) => void
  disabled: boolean
}) {
  const active = stats.find((s) => s.name === schema)
  if (!active || active.unloaded) return null
  const empty = !active.tables && !active.views
  const others = stats.filter((s) => s !== active && (s.tables || s.views)).slice(0, 3)
  if (!empty && !others.length) return null
  return (
    <div className="pg-schema-hint">
      {empty && <span>{tr('当前架构没有表或视图')}</span>}
      {!!others.length && (
        <div>
          <span>{tr('其他架构')}</span>
          {others.map((s) => (
            <button key={s.name} className="link" disabled={disabled} onClick={() => choose(s.name)}>
              <Layers size={13} />
              <span>
                {s.name} · {schemaCounts(s)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export async function openTargetQuery(source: Profile, database: string, schema: string) {
  const id = targetId(source, database, schema)
  await openConnectedQuery(id)
}

export function TargetDialog({
  profile,
  tab,
  database: initial,
  schema: selected,
  manual = false,
}: {
  profile: string
  tab?: string
  database?: string
  schema?: string
  manual?: boolean
}) {
  const p = profileBy(profile)!
  const source = profileBy(sourceId(profile))!
  const tree = useApp((s) => s.sourceTrees[source.id])
  const nested = hasSchemas(p.engine)
  const inspector = isNonSql(p.engine)
  const redis = p.engine === 'redis'
  const editable = !redis && p.engine !== 'oracle' && p.engine !== 'duckdb'
  const [typed, typeName] = useState<string | undefined>(editable && manual ? '' : undefined)
  const entering = typed !== undefined
  const typedName = typed?.trim() ?? ''
  const [database, pick] = useState(initial ?? p.database)
  const [schema, choose] = useState(selected ?? (database === p.database ? p.schema : ''))
  const [loading, pending] = useState(true)
  const [error, fail] = useState('')
  const [refresh, reload] = useState(0)
  const stats = tree?.branches.get(database)?.schemas
  const destination = entering && !nested ? typedName : database
  const id = targetId(source, destination, schema)
  const canSwitch = useApp(
    (s) =>
      !!tab &&
      !s.tx[profile] &&
      !s.jobs[profile] &&
      s.tabs.some((t) => t.kind === 'sql' && t.id === tab && t.profile === profile),
  )
  const ready =
    !loading &&
    !error &&
    (nested
      ? !entering && !!stats?.some((s) => s.name === schema)
      : redis
        ? validRedisDatabase(database)
        : !!destination)
  useEffect(() => {
    let live = true
    pending(true)
    fail('')
    if (entering || (!nested && !refresh)) {
      pending(false)
      return
    }
    void loadBranch(source, nested ? database : p.database, undefined, false, refresh > 0)
      .then((result) => {
        if (!live) return
        if (!nested) return
        const names = result.schemas.map((s) => s.name)
        choose((value) =>
          names.includes(value)
            ? value
            : database === source.database && names.includes(source.schema)
              ? source.schema
              : names.includes(p.engine === 'sqlserver' ? 'dbo' : 'public')
                ? p.engine === 'sqlserver'
                  ? 'dbo'
                  : 'public'
                : (names[0] ?? ''),
        )
      })
      .catch((e) => {
        if (live) fail(message(e))
      })
      .finally(() => {
        if (live) pending(false)
      })
    return () => {
      live = false
    }
  }, [source, database, refresh, entering])
  function readNamedDatabase() {
    if (!typedName || !nested || loading) return
    pick(typedName)
    choose('')
    pending(true)
    reload((count) => count + 1)
    typeName(undefined)
  }
  const useTarget = async (replace: boolean) => {
    if (!ready) return
    const current = get().tabs.find((t) => t.id === tab)
    dismiss()
    if (replace && current?.kind === 'sql' && canSwitch) {
      if (id !== profile) await switchSource(current, id)
    } else await openTargetQuery(source, destination, schema)
  }
  return (
    <Modal
      title={nested ? tr('选择数据库或架构') : tr('选择数据库')}
      icon={Database}
      width={480}
      footer={
        <>
          <Button onClick={dismiss}>{tr('取消')}</Button>
          <Button
            icon={SquareTerminal}
            disabled={!ready}
            tone={canSwitch ? undefined : 'primary'}
            onClick={() => useTarget(false)}
          >
            {inspector ? tr('打开数据库') : tr('新建查询')}
          </Button>
          {canSwitch && (
            <Button tone="primary" disabled={!ready || id === profile} onClick={() => useTarget(true)}>
              {tr('切换当前查询')}
            </Button>
          )}
        </>
      }
    >
      <div className="column exchange-form pg-chooser">
        <div className="pg-origin">
          <Database size={16} />
          <strong className="truncate">{source.name}</strong>
          <span className="grow" />
          {editable && (
            <button
              type="button"
              className="link"
              onClick={() => {
                reload(0)
                fail('')
                typeName(entering ? undefined : '')
              }}
            >
              {entering ? tr('从列表选择') : tr('手动输入库名')}
            </button>
          )}
          <IconButton
            title={tr('重新读取数据库列表')}
            icon={RefreshCw}
            disabled={loading || entering}
            onClick={() => reload((x) => x + 1)}
          />
        </div>
        <Field label={redis ? tr('数据库编号') : tr('目标数据库')}>
          {entering ? (
            <input
              autoFocus
              value={typed}
              placeholder={tr('输入已获授权的数据库名')}
              onChange={(e) => typeName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                e.preventDefault()
                if (nested) readNamedDatabase()
                else void useTarget(false)
              }}
            />
          ) : redis ? (
            <input
              list="redis-databases"
              inputMode="numeric"
              value={database}
              placeholder={tr('请输入数据库编号')}
              onChange={(e) => {
                reload(0)
                pick(e.target.value.trim())
              }}
            />
          ) : (
            <select
              disabled={p.engine === 'oracle' || p.engine === 'duckdb'}
              value={database}
              onChange={(e) => {
                pick(e.target.value)
                choose('')
                pending(true)
                reload(0)
              }}
            >
              {[...new Set([...(tree?.names ?? []), database])].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          )}
        </Field>
        {redis && (
          <datalist id="redis-databases">
            {tree?.names.map((db) => (
              <option key={db} value={db} />
            ))}
          </datalist>
        )}
        {entering && (
          <div className="pg-origin">
            <small className="muted grow">{tr('仅访问当前数据源，不会创建数据库或更改权限。')}</small>
            {nested && (
              <Button disabled={!typedName || loading} onClick={readNamedDatabase}>
                {tr('读取架构')}
              </Button>
            )}
          </div>
        )}
        {nested && !entering && (
          <Field label={tr('目标架构')}>
            <select
              value={schema}
              disabled={loading || !stats?.length || !!error}
              onChange={(e) => choose(e.target.value)}
            >
              {loading ? (
                <option>{tr('正在读取可访问的对象…')}</option>
              ) : (
                stats && <SchemaOptions stats={stats} />
              )}
            </select>
          </Field>
        )}
        {error ? (
          <p className="inline-error">{error}</p>
        ) : (
          nested &&
          !entering &&
          !loading &&
          stats &&
          (!stats.length ? (
            <p className="muted">{tr('当前账号没有可访问的用户架构。')}</p>
          ) : (
            <SchemaHint stats={stats} schema={schema} choose={choose} disabled={loading} />
          ))
        )}
        <p className="muted">
          {inspector
            ? tr('在当前数据源下打开，不新增连接配置。')
            : canSwitch
              ? tr('只切换当前查询的执行目标，其他标签页保持不变。')
              : !nested
                ? tr('新查询使用所选数据库，原有标签页及事务保持不变。')
                : tr('新查询使用所选数据库和架构，原有标签页及事务保持不变。')}
        </p>
      </div>
    </Modal>
  )
}

export function VisibilityDialog({ profile, database }: { profile: string; database?: string }) {
  const tree = useApp((s) => s.sourceTrees[profile])
  const inspector = isNonSql(profileBy(profile)?.engine)
  const branch = database ? tree?.branches.get(database) : undefined
  const scope = branch ?? tree
  const names = branch ? branch.schemas.map((s) => s.name) : (tree?.names ?? [])
  const Icon = database ? Layers : Database
  const [chosen, select] = useState(() => new Set(scope?.shown ?? names))
  const [q, search] = useState('')
  const visible = names.filter((n) => n.toLowerCase().includes(q.trim().toLowerCase()))
  const selected = names.filter((n) => chosen.has(n))
  function change(items: string[], add: boolean) {
    const next = new Set(chosen)
    for (const name of items)
      if (add) next.add(name)
      else next.delete(name)
    select(next)
  }
  return (
    <Modal
      icon={Icon}
      title={database ? tr('选择显示的架构') : tr('选择显示的数据库')}
      width={420}
      footer={
        <>
          <small className="grow">
            {selected.length} / {names.length}
          </small>
          <Button onClick={dismiss}>{tr('取消')}</Button>
          <Button
            tone="primary"
            disabled={!selected.length}
            onClick={() => {
              setVisibility(profile, selected.length === names.length ? undefined : selected, database)
              dismiss()
            }}
          >
            {tr('应用')}
          </Button>
        </>
      }
    >
      <div className="column pg-filter">
        {database && (
          <strong className="truncate" title={database}>
            {database}
          </strong>
        )}
        <div className="input-icon">
          <Search size={14} />
          <input
            autoFocus
            value={q}
            placeholder={database ? tr('搜索架构…') : tr('搜索数据库…')}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <div className="pg-check-all">
          <button className="link" onClick={() => change(visible, true)}>
            {tr('全选')}
          </button>
          <button className="link" onClick={() => change(visible, false)}>
            {tr('取消全选')}
          </button>
        </div>
        <div className="pg-checks">
          {visible.map((n) => (
            <label key={n}>
              <input
                type="checkbox"
                checked={chosen.has(n)}
                onChange={(e) => change([n], e.target.checked)}
              />
              <Icon size={14} />
              <span className="truncate" title={n}>
                {n}
              </span>
            </label>
          ))}
          {!visible.length && <div className="muted">{tr('没有匹配的对象')}</div>}
        </div>
        <small className="muted">
          {inspector
            ? tr('只影响左侧目录，不会更改查询目标。')
            : tr('影响左侧目录和对象搜索范围，不会更改查询目标。')}
        </small>
      </div>
    </Modal>
  )
}
