import { tr } from '../../shared/i18n'
import { useMemo, useState } from 'react'
import { Braces, Copy, FileCode2, ListChecks, Plus, X } from 'lucide-react'
import { operators, type Operator } from '../../shared/model'
import { isBinary, isNumeric } from '../../shared/sql/statements'
import {
  blankSelection,
  functions,
  queryText,
  relatedTables,
  type Criterion,
  type FieldRef,
  type Join,
  type Picked,
  type SelectSpec,
} from '../../shared/sql/select'
import { copyText, dismiss, get, profileBy, useApp } from '../state'
import { message } from '../api'
import { Button, IconButton, Modal } from '../primitives'
import { openSql } from '../workbench'

export default function Builder({ profile, name }: { profile: string; name?: string }) {
  const p = profileBy(profile)!
  const catalog = useApp((s) => s.catalogs[profile])
  const tables = catalog?.tables ?? []
  const focus = get().focused
  const origin = name ?? (focus?.profile === profile ? focus.table : undefined)
  const [spec, set] = useState(() =>
    blankSelection(tables.find((t) => t.name === origin)?.name ?? tables[0]?.name ?? ''),
  )
  const [search, find] = useState('')
  const { table, selection, joins, filters } = spec
  const patch = (update: Partial<SelectSpec>) => set((s) => ({ ...s, ...update }))
  const names = useMemo(() => [table, ...joins.map((j) => j.table)], [table, joins])
  const choices = useMemo(() => relatedTables(tables, names), [tables, names])
  const selected = names.map((n) => tables.find((t) => t.name === n))
  const fields = selected.flatMap(
    (t, at) => t?.columns.map((c) => ({ at, column: c.name, type: c.type })) ?? [],
  )
  const available = fields.filter((f) => !isBinary(f.type))
  const position = (f: FieldRef) => selection.findIndex((i) => i.at === f.at && i.column === f.column)
  function toggle(f: FieldRef) {
    const pos = position(f)
    patch({
      selection:
        pos < 0
          ? [...selection, { ...f, fn: f.at === -1 ? 'COUNT' : '', order: '' }]
          : selection.filter((_, i) => i !== pos),
    })
  }
  function dropJoin() {
    const keep = (f: FieldRef) => f.at < joins.length
    patch({ joins: joins.slice(0, -1), selection: selection.filter(keep), filters: filters.filter(keep) })
  }
  const update = (i: number, change: Partial<Picked>) =>
    patch({ selection: selection.map((v, j) => (j === i ? { ...v, ...change } : v)) })
  const condition = (i: number, change: Partial<Criterion>) =>
    patch({ filters: filters.map((v, j) => (j === i ? { ...v, ...change } : v)) })
  const count = { at: -1, column: '*' }
  let sql = '',
    error = ''
  try {
    sql = queryText(p.engine, tables, spec)
  } catch (err) {
    error = message(err)
  }
  return (
    <Modal
      title={tr('可视化查询')}
      icon={ListChecks}
      width={923}
      footer={
        <>
          <span className="grow truncate muted">
            {p.name} · {catalog?.schema}
          </span>
          <Button icon={Copy} disabled={!sql} onClick={() => copyText(sql)}>
            {tr('复制 SQL')}
          </Button>
          <Button
            icon={FileCode2}
            tone="primary"
            disabled={!sql}
            onClick={() => {
              dismiss()
              openSql(sql, profile, table + tr(' 查询.sql'))
            }}
          >
            {tr('在编辑器打开')}
          </Button>
        </>
      }
    >
      <div className="visual-query">
        <div className="builder-source row">
          <strong>{tr('主表')}</strong>
          <select
            aria-label={tr('主表')}
            value={table}
            onChange={(e) => {
              set(blankSelection(e.target.value))
              find('')
            }}
          >
            {tables.map((t) => (
              <option key={t.name}>{t.name}</option>
            ))}
          </select>
          <select
            aria-label={tr('添加外键关联')}
            value=""
            disabled={!choices.length}
            onChange={(e) => {
              patch({ joins: [...joins, choices[Number(e.target.value)]] })
              find('')
            }}
          >
            <option value="" disabled>
              {choices.length ? tr('＋ 添加外键关联') : tr('无其他关联表')}
            </option>
            {choices.map((j, i) => (
              <option key={i} value={i}>
                {j.table} · {names[j.source]}.{j.pairs[0].column} → {j.pairs[0].target}
              </option>
            ))}
          </select>
          <span className="grow" />
          <label className="row">
            <input
              type="checkbox"
              checked={spec.distinct}
              onChange={(e) => patch({ distinct: e.target.checked })}
            />
            {tr('去重')}
          </label>
          <label className="row">
            {tr('最多')}
            <input
              aria-label={tr('最多行数')}
              type="number"
              min={1}
              max={50000}
              value={spec.limit || ''}
              onChange={(e) => patch({ limit: Number(e.target.value) })}
            />
            {tr('行')}
          </label>
        </div>
        <div className="builder-grid">
          <aside>
            <input placeholder={tr('查找字段')} value={search} onChange={(e) => find(e.target.value)} />
            <label className="row">
              <input type="checkbox" checked={position(count) >= 0} onChange={() => toggle(count)} />
              {tr('行数 COUNT(*)')}
            </label>
            {selected.map(
              (t, at) =>
                t && (
                  <div key={at}>
                    <h4 className="truncate" title={t.name}>
                      t{at + 1} · {t.name}
                    </h4>
                    {t.columns
                      .filter((c) => c.name.toLowerCase().includes(search.toLowerCase()))
                      .map((c) => {
                        const field = { at, column: c.name }
                        return (
                          <label className="row" key={c.name} title={c.name + ' · ' + c.type}>
                            <input
                              type="checkbox"
                              aria-label={tr('选择 ') + t.name + '.' + c.name}
                              checked={position(field) >= 0}
                              onChange={() => toggle(field)}
                            />
                            <span className="grow truncate">{c.name}</span>
                            <small className="muted truncate">{c.type}</small>
                          </label>
                        )
                      })}
                  </div>
                ),
            )}
          </aside>
          <div className="builder-opts column">
            {!!joins.length && (
              <>
                <h4>{tr('关联条件')}</h4>
                {joins.map((j, i) => (
                  <div key={i} className="row join-line">
                    <select
                      aria-label={tr('关联方式 ') + (i + 1)}
                      value={j.kind}
                      onChange={(e) =>
                        patch({
                          joins: joins.map((v, k) =>
                            k === i ? { ...v, kind: e.target.value as Join['kind'] } : v,
                          ),
                        })
                      }
                    >
                      <option value="LEFT">LEFT JOIN</option>
                      <option value="INNER">INNER JOIN</option>
                    </select>
                    <code>
                      {j.pairs
                        .map(
                          (pair) => names[j.source] + '.' + pair.column + ' = ' + j.table + '.' + pair.target,
                        )
                        .join(' AND ')}
                    </code>
                    <span className="grow" />
                    {i === joins.length - 1 && (
                      <IconButton small title={tr('移除最后一条关联')} icon={X} onClick={dropJoin} />
                    )}
                  </div>
                ))}
              </>
            )}
            <h4>
              {tr('返回字段')}{' '}
              <small>
                {selection.some((i) => i.fn) ? tr('未汇总字段自动分组') : tr('在左侧勾选，按选择顺序排列')}
              </small>
            </h4>
            {!selection.length && <p className="muted">{tr('默认返回主表全部字段')}</p>}
            {selection.map((item, i) => {
              const key = item.at === -1 ? tr('行数') : 't' + (item.at + 1) + '.' + item.column
              const type = fields.find((f) => f.at === item.at && f.column === item.column)?.type ?? ''
              return (
                <div className="row builder-choice" key={key}>
                  <code className="grow truncate" title={key}>
                    {key}
                  </code>
                  <select
                    disabled={item.at === -1}
                    aria-label={tr('汇总 ') + key}
                    value={item.fn}
                    onChange={(e) => update(i, { fn: e.target.value as Picked['fn'] })}
                  >
                    {Object.entries(functions).map(([f, label]) => (
                      <option
                        key={f}
                        value={f}
                        disabled={
                          !!f &&
                          (isBinary(type) || (['SUM', 'AVG'].includes(f) && !isNumeric(type, p.engine)))
                        }
                      >
                        {label}
                        {f ? ' · ' + f : ''}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={tr('排序 ') + key}
                    value={item.order}
                    onChange={(e) => update(i, { order: e.target.value as Picked['order'] })}
                  >
                    <option value="">{tr('不排序')}</option>
                    <option value="ASC">{tr('升序')}</option>
                    <option value="DESC">{tr('降序')}</option>
                  </select>
                  <IconButton small title={tr('移除字段')} icon={X} onClick={() => toggle(item)} />
                </div>
              )
            })}
            <div className="row">
              <h4>{tr('筛选条件')}</h4>
              <span className="grow" />
              {filters.length > 1 && (
                <select
                  value={spec.mode}
                  aria-label={tr('匹配方式')}
                  onChange={(e) => patch({ mode: e.target.value as SelectSpec['mode'] })}
                >
                  <option value="AND">{tr('满足全部')}</option>
                  <option value="OR">{tr('满足任一')}</option>
                </select>
              )}
              <Button
                small
                tone="ghost"
                icon={Plus}
                disabled={!available.length || filters.length >= 25}
                onClick={() => patch({ filters: [...filters, { ...available[0], op: 'eq', value: '' }] })}
              >
                {tr('添加条件')}
              </Button>
            </div>
            {filters.map((f, i) => (
              <div key={i} className="row builder-predicate">
                <select
                  aria-label={tr('条件字段 ') + (i + 1)}
                  value={available.findIndex((v) => v.at === f.at && v.column === f.column)}
                  onChange={(e) => condition(i, { ...available[Number(e.target.value)], value: '' })}
                >
                  {available.map((v, j) => (
                    <option value={j} key={j}>
                      t{v.at + 1}.{v.column}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={tr('运算符 ') + (i + 1)}
                  value={f.op}
                  onChange={(e) => condition(i, { op: e.target.value as Operator })}
                >
                  {Object.entries(operators).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <input
                  className="grow"
                  aria-label={tr('条件值 ') + (i + 1)}
                  value={f.value}
                  disabled={['isnull', 'notnull'].includes(f.op)}
                  placeholder={['contains', 'starts'].includes(f.op) ? tr('文本') : tr('值或 :name')}
                  onChange={(e) => condition(i, { value: e.target.value })}
                />
                <IconButton
                  small
                  title={tr('移除条件')}
                  icon={X}
                  onClick={() => patch({ filters: filters.filter((_, k) => k !== i) })}
                />
              </div>
            ))}
            <h4 className="row">
              <Braces size={14} />
              {tr('SQL 预览')}
            </h4>
            {error ? <p className="inline-error">{error}</p> : <pre className="preview code">{sql}</pre>}
          </div>
        </div>
      </div>
    </Modal>
  )
}
