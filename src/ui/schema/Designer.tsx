import { objectScope } from '../../shared/sql/statements'
import { targetLabel } from '../../shared/connections/connectionScope'
import { tr } from '../../shared/i18n'
import { productionTarget, productionNotice } from '../../shared/connections/production'
import { useTableUsages, usageSummary } from '../catalog/TableUsages'
import { useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Code2,
  Database,
  Link2,
  Play,
  Plus,
  TableProperties,
  Trash2,
  X,
} from 'lucide-react'
import {
  createSql,
  alterSql,
  fieldTypes,
  newColumn,
  type DraftColumn,
  type Operation,
} from '../../shared/catalog/design'
import { implicitDdl } from '../../shared/model'
import { call, message } from '../api'
import { Button, cx, Field, IconButton, Modal, Toggle } from '../primitives'
import { ask, dismiss, get, profileBy, set, tableBy, toast, useApp } from '../state'
import { closeTab, job, openSql, openTable, refresh } from '../workbench'

const operations: Record<Operation, string> = {
  get add() {
    return tr('新增列')
  },
  get rename() {
    return tr('重命名列')
  },
  get index() {
    return tr('新建索引')
  },
  get 'rename-table'() {
    return tr('重命名表')
  },
  get drop() {
    return tr('删除列')
  },
}
export default function Designer({ profile, name }: { profile: string; name?: string }) {
  const id = profile,
    p = profileBy(id)!,
    e = p.engine,
    t = name ? tableBy(id, name) : undefined
  const cat = useApp((s) => s.catalogs[id])
  const [title, rename] = useState(name ?? ''),
    [columns, change] = useState<DraftColumn[]>(name ? [newColumn(e)] : [newColumn(e, true), newColumn(e)])
  const [op, operation] = useState<Operation>('add'),
    [target, update] = useState('')
  const [selected, select] = useState<string[]>(t ? [t.columns[0]?.name].filter(Boolean) : [])
  const [unique, distinct] = useState(false),
    [relation, rel] = useState<number>()
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const edit = !!name,
    drop = op === 'drop'
  const checkUsage = (drop || op === 'rename' || op === 'rename-table') && !!name
  const { summary, foreign, views } = useTableUsages(id, checkUsage ? name : undefined)
  const checking = checkUsage && (!summary || views === 'loading')
  const impact = summary ? usageSummary(summary, foreign.length, views) : ''
  let sql = '',
    validation = ''
  try {
    sql = name
      ? alterSql(e, name, op, columns[0], selected, target, unique, objectScope(p, cat))
      : createSql(e, title, columns, objectScope(p, cat))
  } catch (err) {
    validation = message(err)
  }
  function patch(idx: number, part: Partial<DraftColumn>) {
    change(columns.map((c, i) => (i === idx ? { ...c, ...part } : c)))
    setError('')
  }
  function move(i: number, d: number) {
    const next = [...columns]
    ;[next[i], next[i + d]] = [next[i + d], next[i]]
    change(next)
    rel(undefined)
  }
  async function submit() {
    if (!sql || busy || checking) return
    if (
      (edit || p.env === 'prod') &&
      !(await ask({
        title: drop ? tr('确认永久删除这一列？') : tr('确认执行结构变更？'),
        description:
          targetLabel(p) +
          ' · ' +
          (drop
            ? tr('此列中的全部数据将被删除，建议先备份。')
            : implicitDdl(e)
              ? tr('结构变更可能隐式提交当前事务。')
              : tr('请检查生成的 SQL 和目标数据库。')) +
          (impact ? '\n' + tr('当前表的引用') + ' · ' + impact : ''),
        code: sql,
        accept: drop ? tr('删除列') : tr('执行'),
        danger: drop || p.env === 'prod',
        production: productionNotice(p),
      }))
    )
      return
    setBusy(true)
    try {
      const result = await job(id, tr('修改表结构'), () =>
        call('execute', {
          id,
          sql,
          object: name,
          maxRows: 10,
          approved: true,
          confirmedTarget: productionTarget(p, name),
          history: get().prefs.keepHistory,
        }),
      )
      if (result.results[0].error) throw new Error(result.results[0].error)
      if (get().prefs.keepHistory) set({ history: await call('history') })
      const newName = op === 'rename-table' ? target.trim() : title.trim()
      const impacted = get().tabs.filter(
        (tab) => tab.kind === 'table' && tab.profile === id && tab.table === name,
      )
      for (const tab of impacted) await closeTab(tab.id, true)
      await refresh(id, true)
      dismiss()
      await openTable(id, newName, 'columns')
      toast((edit ? tr('表结构已更新') : tr('数据表已创建')) + (get().tx[id] ? tr('，需提交事务后生效') : ''))
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }
  const pending =
    !!name &&
    get().tabs.some(
      (tab) =>
        tab.kind === 'table' && tab.profile === id && tab.table === name && Object.keys(tab.edits).length,
    )
  const ref = relation !== undefined ? columns[relation] : undefined
  const row = (c: DraftColumn, i: number) => {
    const vector = c.type.startsWith('VECTOR(')
    const autoOK = e !== 'duckdb' && /^(INTEGER|INT|BIGINT|SMALLINT|NUMBER\(\d+\))$/.test(c.type)
    return (
      <div key={i} className={cx('design-row', edit && 'alter')}>
        <input
          aria-label={tr('列名 ') + (i + 1)}
          value={c.name}
          placeholder={tr('字段名称')}
          onChange={(ev) => patch(i, { name: ev.target.value })}
        />
        <select
          aria-label={tr('列类型 ') + (i + 1)}
          value={c.type}
          onChange={(ev) =>
            patch(i, {
              type: ev.target.value,
              auto: c.auto && /^(INTEGER|INT|BIGINT|SMALLINT|NUMBER\(\d+\))$/.test(ev.target.value),
            })
          }
        >
          {vector && !fieldTypes[e].includes(c.type) && <option>{c.type}</option>}
          {fieldTypes[e].map((type) => (
            <option key={type}>{type}</option>
          ))}
        </select>
        {!edit && (
          <input
            type="checkbox"
            aria-label={tr('主键 ') + (i + 1)}
            checked={c.primary}
            disabled={vector && !c.primary}
            onChange={(ev) =>
              patch(i, {
                primary: ev.target.checked,
                required: ev.target.checked || c.required,
                auto: ev.target.checked && c.auto,
              })
            }
          />
        )}
        <input
          type="checkbox"
          aria-label={tr('非空 ') + (i + 1)}
          checked={c.required}
          disabled={c.primary || (edit && e === 'duckdb')}
          onChange={(ev) => patch(i, { required: ev.target.checked })}
        />
        {!edit && (
          <input
            type="checkbox"
            aria-label={tr('自动编号 ') + (i + 1)}
            checked={c.auto}
            disabled={!autoOK}
            onChange={(ev) =>
              patch(i, {
                auto: ev.target.checked,
                primary: ev.target.checked || c.primary,
                required: ev.target.checked || c.required,
              })
            }
          />
        )}
        <input
          type="checkbox"
          aria-label={tr('唯一 ') + (i + 1)}
          checked={c.unique || c.primary}
          disabled={c.primary || (vector && !c.unique) || (edit && (e === 'sqlite' || e === 'duckdb'))}
          onChange={(ev) => patch(i, { unique: ev.target.checked })}
        />
        <input
          aria-label={tr('默认值 ') + (i + 1)}
          placeholder={tr('无')}
          disabled={c.auto}
          value={c.value}
          onChange={(ev) => patch(i, { value: ev.target.value })}
        />
        {!edit && (
          <div className="row design-actions">
            <IconButton
              small
              title={tr('设置外键')}
              disabled={vector && !c.ref}
              className={c.ref ? 'fk-active' : ''}
              icon={Link2}
              onClick={() => rel(relation === i ? undefined : i)}
            />
            <IconButton small title={tr('上移')} icon={ArrowUp} disabled={!i} onClick={() => move(i, -1)} />
            <IconButton
              small
              title={tr('下移')}
              icon={ArrowDown}
              disabled={i === columns.length - 1}
              onClick={() => move(i, 1)}
            />
            <IconButton
              small
              title={tr('移除字段')}
              icon={X}
              disabled={columns.length === 1}
              onClick={() => {
                change(columns.filter((_, idx) => idx !== i))
                rel(undefined)
              }}
            />
          </div>
        )}
        {vector && (
          <label className="row vector-dimension">
            {tr('向量维度')}
            <input
              type="number"
              min={1}
              max={16000}
              step={1}
              aria-label={tr('向量维度 ') + (i + 1)}
              value={c.type.slice(7, -1)}
              onChange={(ev) => patch(i, { type: 'VECTOR(' + ev.target.value + ')' })}
            />
            <small>{tr('1 到 16,000，输入向量时用数字数组，例如 [1, 2, 3]')}</small>
          </label>
        )}
      </div>
    )
  }
  return (
    <Modal
      title={edit ? tr('修改表结构 · ') + name : tr('新建数据表')}
      icon={TableProperties}
      width={edit ? 665 : 870}
      onClose={() => {
        if (!busy) dismiss()
      }}
      footer={
        <>
          <Button
            tone="ghost"
            icon={Code2}
            disabled={!sql || busy}
            onClick={() => {
              dismiss()
              openSql(sql, id, (name || title) + '.sql')
            }}
          >
            {tr('在编辑器中打开')}
          </Button>
          <span className="grow" />
          <Button onClick={dismiss} disabled={busy}>
            {tr('取消')}
          </Button>
          <Button
            tone={drop ? 'danger' : 'primary'}
            busy={busy}
            disabled={!sql || pending || p.readOnly || checking}
            icon={drop ? Trash2 : Play}
            onClick={submit}
          >
            {edit ? tr('执行变更') : tr('创建表')}
          </Button>
        </>
      }
    >
      <div className="column design-body">
        <div className="row design-target">
          <Database size={15} />
          {p.engine === 'postgres' ? targetLabel(p) : p.name + ' / ' + cat?.schema}
          {!edit && (
            <>
              <span className="sep" />
              <span>{tr('表名')}</span>
              <input
                autoFocus
                aria-label={tr('表名')}
                className="grow"
                value={title}
                placeholder={tr('例如 order_items')}
                onChange={(ev) => rename(ev.target.value)}
              />
            </>
          )}
        </div>
        {edit && (
          <div className="segment">
            {(Object.entries(operations) as [Operation, string][])
              .filter(([key]) => e !== 'firebird' || key !== 'rename-table')
              .map(([k, v]) => (
                <button
                  className={cx(op === k && 'active')}
                  key={k}
                  onClick={() => {
                    operation(k)
                    update('')
                    setError('')
                    select(t ? [t.columns[0]?.name].filter(Boolean) : [])
                  }}
                >
                  {v}
                </button>
              ))}
          </div>
        )}
        {!edit || op === 'add' ? (
          <div className="design-fields">
            <div className={cx('design-row captions', edit && 'alter')}>
              <span>{tr('列名')}</span>
              <span>{tr('数据类型')}</span>
              {!edit && <span>{tr('主键')}</span>}
              <span>{tr('非空')}</span>
              {!edit && <span>{tr('自增')}</span>}
              <span>{tr('唯一')}</span>
              <span>{tr('默认值')}</span>
              {!edit && <span>{tr('操作')}</span>}
            </div>
            {columns.map(row)}
            {ref && relation !== undefined && (
              <div className="row fk-settings">
                <Link2 size={15} />
                <b>{ref.name || tr('字段 ') + (relation + 1)}</b> {tr('引用')}
                <select
                  value={ref.ref}
                  onChange={(ev) => {
                    const other = tableBy(id, ev.target.value)
                    patch(relation, {
                      ref: ev.target.value,
                      target: other?.columns.find((c) => c.pk)?.name || other?.columns[0]?.name || '',
                    })
                  }}
                >
                  <option value="">{tr('无外键')}</option>
                  {cat?.tables
                    .filter((t) => t.kind === 'table')
                    .map((t) => (
                      <option key={t.name}>{t.name}</option>
                    ))}
                </select>
                {ref.ref && (
                  <select value={ref.target} onChange={(ev) => patch(relation, { target: ev.target.value })}>
                    {tableBy(id, ref.ref)?.columns.map((c) => (
                      <option key={c.name}>{c.name}</option>
                    ))}
                  </select>
                )}
                <span className="grow" />
                <IconButton icon={X} title={tr('收起外键设置')} onClick={() => rel(undefined)} />
              </div>
            )}
            {!edit && (
              <Button tone="ghost" icon={Plus} onClick={() => change([...columns, newColumn(e)])}>
                {tr('添加字段')}
              </Button>
            )}
          </div>
        ) : (
          <>
            {op === 'index' ? (
              <>
                <div className="check-fields">
                  {t?.columns.map((c) => (
                    <label key={c.name}>
                      <input
                        type="checkbox"
                        checked={selected.includes(c.name)}
                        onChange={(ev) =>
                          select(
                            ev.target.checked ? [...selected, c.name] : selected.filter((n) => n !== c.name),
                          )
                        }
                      />
                      {c.name}
                    </label>
                  ))}
                </div>
                <Toggle label={tr('唯一索引')} checked={unique} onChange={distinct} />
              </>
            ) : (
              op !== 'rename-table' && (
                <Field label={tr('原字段')}>
                  <select value={selected[0]} onChange={(ev) => select([ev.target.value])}>
                    {t?.columns.map((c) => (
                      <option key={c.name}>{c.name}</option>
                    ))}
                  </select>
                </Field>
              )
            )}
            {!drop && (
              <Field label={op === 'index' ? tr('索引名') : tr('新名称')}>
                <input
                  value={target}
                  onChange={(ev) => update(ev.target.value)}
                  placeholder={tr('输入名称')}
                />
              </Field>
            )}
          </>
        )}
        <h4>{tr('SQL 预览')}</h4>
        <pre className="preview">{sql || validation}</pre>
        {impact && (
          <p className="inline-usage">
            {tr('当前表的引用')} · {impact} · {tr('不会自动修改引用。')}
          </p>
        )}
        {pending && <p className="inline-error">{tr('请先提交或撤销该表的暂存数据。')}</p>}
        {error && <p className="inline-error">{error}</p>}
      </div>
    </Modal>
  )
}
