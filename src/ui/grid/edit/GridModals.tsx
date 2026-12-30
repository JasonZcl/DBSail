import { tr } from '../../../shared/i18n'
import { useState } from 'react'
import { Check, ListFilter, Plus, X, FileCheck2, RotateCcw, PencilLine } from 'lucide-react'
import {
  type Filter,
  type Field as FieldType,
  type Table,
  type Cell,
  type Change,
  operators,
} from '../../../shared/model'
import { isBinary } from '../../../shared/sql/statements'
import { bulkColumn, updateRows } from './gridEdits'
import { Button, IconButton, Modal, Field, Toggle } from '../../primitives'
import { required, skipClone, type RowEntry } from './rowClone'
import { entryValue } from '../gridLogic'
import { type TableTab } from '../../state'
import { message } from '../../api'
import { stage, stageMany } from '../../workbench'

export function BatchUpdateModal({
  tab,
  table,
  ids,
  initial,
  close,
}: {
  tab: TableTab
  table: Table
  ids: number[]
  initial?: number
  close: () => void
}) {
  const choices = table.columns.map((field, i) => ({ field, i })).filter(({ field }) => bulkColumn(field))
  const [j, set] = useState(choices.find((c) => c.i === initial)?.i ?? choices[0].i)
  const [value, write] = useState('')
  const [isNull, makeNull] = useState(false)
  const [error, err] = useState('')
  const c = table.columns[j]
  const save = () => {
    try {
      const next = entryValue(c, isNull ? 'null' : 'value', value)
      if (next === undefined) return
      const applied = stageMany(tab, (prev) => updateRows(tab.page!.rows, prev, ids, c, j, next))
      if (!applied) {
        err(tr('未暂存变更，请检查新值、修改数量和所选行。'))
        return
      }
      close()
    } catch (e) {
      err(message(e))
    }
  }
  return (
    <Modal
      title={tr('批量修改')}
      icon={PencilLine}
      width={448}
      onClose={close}
      footer={
        <>
          <small className="grow">
            {tr('已选 ')}
            {ids.length} {tr('行')}
          </small>
          <Button onClick={close}>{tr('取消')}</Button>
          <Button tone="primary" icon={Check} onClick={save}>
            {tr('暂存修改')}
          </Button>
        </>
      }
    >
      <div className="column exchange-form">
        <Field label={tr('修改字段')}>
          <select
            value={j}
            onChange={(e) => {
              set(Number(e.target.value))
              write('')
              makeNull(false)
              err('')
            }}
          >
            {choices.map(({ field, i }) => (
              <option key={i} value={i}>
                {field.name} · {field.type}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label={tr('统一新值')}
          hint={isNull ? tr('将所选行的此字段改为 NULL。') : tr('文本字段留空会写入空字符串。')}
        >
          <input
            autoFocus
            disabled={isNull}
            placeholder={isNull ? 'NULL' : tr('输入新值')}
            value={value}
            onChange={(e) => {
              write(e.target.value)
              err('')
            }}
          />
        </Field>
        {c.nullable && <Toggle label={tr('设为 NULL')} checked={isNull} onChange={makeNull} />}
        <p className="muted">{tr('仅修改所选行的这个字段。提交前可撤销，并能预览每条 SQL。')}</p>
        {error && <p className="inline-error">{error}</p>}
      </div>
    </Modal>
  )
}
export function FilterModal({
  fields,
  value,
  submit,
  close,
}: {
  fields: FieldType[]
  value: Filter[]
  submit: (f: Filter[]) => void
  close: () => void
}) {
  const add = (): Filter => ({ column: fields[0]?.name || '', op: 'contains', value: '' })
  const [filters, setFilters] = useState<Filter[]>(value.length ? value : [add()])
  const update = (i: number, p: Partial<Filter>) =>
    setFilters(filters.map((f, j) => (i === j ? { ...f, ...p } : f)))
  return (
    <Modal
      title={tr('筛选条件')}
      width={630}
      icon={ListFilter}
      onClose={close}
      footer={
        <>
          <Button tone="ghost" icon={RotateCcw} onClick={() => submit([])}>
            {tr('清除筛选')}
          </Button>
          <span className="grow" />
          <Button onClick={close}>{tr('取消')}</Button>
          <Button tone="primary" onClick={() => submit(filters)}>
            {tr('应用筛选')}
          </Button>
        </>
      }
    >
      <div
        className="filter-builder"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit(filters)
        }}
      >
        {filters.map((f, i) => (
          <div key={i} className="filter-line">
            <span className="muted">{i ? tr('并且') : tr('当')}</span>
            <select
              aria-label={tr('筛选字段')}
              value={f.column}
              onChange={(e) => update(i, { column: e.target.value })}
            >
              {fields.map((c, j) => (
                <option key={j}>{c.name}</option>
              ))}
            </select>
            <select
              aria-label={tr('比较条件')}
              value={f.op}
              onChange={(e) => update(i, { op: e.target.value as Filter['op'] })}
            >
              {Object.entries(operators).map(([k, n]) => (
                <option key={k} value={k}>
                  {n}
                </option>
              ))}
            </select>
            {f.op === 'isnull' || f.op === 'notnull' ? (
              <span />
            ) : (
              <input
                autoFocus={i === 0}
                value={f.value}
                placeholder={tr('输入值')}
                onChange={(e) => update(i, { value: e.target.value })}
              />
            )}
            <IconButton
              title={tr('删除条件')}
              icon={X}
              onClick={() => setFilters(filters.filter((_, j) => i !== j))}
            />
          </div>
        ))}
        <Button
          tone="ghost"
          icon={Plus}
          onClick={() => setFilters([...filters, add()])}
          disabled={filters.length >= 25}
        >
          {tr('添加条件')}
        </Button>
      </div>
    </Modal>
  )
}
export function RowModal({
  tab,
  table,
  index,
  close,
  inserted,
}: {
  tab: TableTab
  table: Table
  index: number
  close: () => void
  inserted: () => void
}) {
  const old = tab.page?.rows[index],
    added = index < 0
  const [data, setData] = useState(() =>
    table.columns.map((c, i) => {
      const pending = tab.edits[index]?.values
      const explicit = pending && Object.hasOwn(pending, c.name)
      const val = explicit ? pending[c.name] : old?.[i]
      const defaultMode = added && (c.auto || c.default !== null || c.nullable || c.generated)
      const mode: 'value' | 'null' | 'default' =
        val === null ? 'null' : val === undefined && defaultMode ? 'default' : 'value'
      return { mode, text: val == null ? '' : String(val) }
    }),
  )
  const [error, setError] = useState('')
  const update = (i: number, p: Partial<{ mode: 'value' | 'null' | 'default'; text: string }>) =>
    setData(data.map((item, j) => (i === j ? { ...item, ...p } : item)))
  const save = () => {
    try {
      const entries: [string, Cell][] = []
      table.columns.forEach((c, i) => {
        if (c.generated || isBinary(c.type)) return
        const item = data[i]
        const val = entryValue(c, item.mode, item.text)
        if (val === undefined) return
        if (
          !added &&
          (val === old?.[i] || (val !== null && old?.[i] !== null && String(val) === String(old?.[i])))
        )
          return
        entries.push([c.name, val])
      })
      const change: Change = {
        action: added ? 'insert' : 'update',
        original: old,
        values: Object.fromEntries(entries),
      }
      const applied = stage(tab, index, entries.length || added ? change : undefined)
      if (added && !applied) {
        setError(tr('未能暂存，请检查连接状态和待提交的更改。'))
        return
      }
      if (added && !tab.edits[index]) inserted()
      close()
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <Modal
      title={(added ? tr('新增行 · ') : tr('编辑行 · ')) + table.name}
      width={645}
      icon={added ? Plus : FileCheck2}
      onClose={close}
      footer={
        <>
          <span className="grow muted">{tr('暂存后可在提交前预览 SQL')}</span>
          <Button onClick={close}>{tr('取消')}</Button>
          <Button tone="primary" icon={Check} onClick={save}>
            {tr('暂存')}
          </Button>
        </>
      }
    >
      <RowFields table={table} data={data} added={added} update={update} />
      {error && <p className="inline-error">{error}</p>}
    </Modal>
  )
}

export function RowFields({
  table,
  data,
  added,
  update,
  clone,
}: {
  table: Table
  data: RowEntry[]
  added: boolean
  update: (i: number, p: Partial<RowEntry>) => void
  clone?: { hidden: Set<number>; unique: Set<string> }
}) {
  const [multiline, setMultiline] = useState(new Set<number>())
  const first = table.columns.findIndex((c) => !c.generated && !isBinary(c.type) && (!added || !c.auto))
  return (
    <div className="record-form">
      {table.columns.map((c, i) => {
        const locked = clone ? skipClone(c) : c.generated || isBinary(c.type)
        const Input = /[\r\n]/.test(data[i].text) || multiline.has(i) ? 'textarea' : 'input'
        return (
          <div className="record-line" key={c.name} data-field={i}>
            <div className="truncate" title={c.name}>
              <strong>{c.name}</strong>
              {(clone ? required(c) : !c.nullable && !c.auto && !c.generated) && (
                <b className="danger-text"> *</b>
              )}
              <small>
                {c.type}
                {c.pk && ' · PK'}
                {clone?.unique.has(c.name) && ' · UNIQUE'}
                {clone?.hidden.has(i) && ' · ' + tr('隐藏列')}
              </small>
            </div>
            <Input
              aria-label={c.name}
              autoFocus={i === first}
              value={data[i].mode === 'value' ? data[i].text : ''}
              disabled={locked}
              placeholder={
                locked
                  ? tr('自动生成或二进制字段')
                  : data[i].mode === 'default'
                    ? c.auto
                      ? tr('自动生成')
                      : (c.default ?? tr('默认值'))
                    : data[i].mode === 'null'
                      ? 'NULL'
                      : tr('输入值')
              }
              onChange={(e) => {
                if (Input === 'textarea' && !multiline.has(i)) setMultiline(new Set(multiline).add(i))
                update(i, { text: e.target.value, mode: 'value' })
              }}
            />
            <select
              aria-label={c.name + tr(' 赋值')}
              disabled={locked}
              value={data[i].mode}
              onChange={(e) => update(i, { mode: e.target.value as 'value' | 'null' | 'default' })}
            >
              <option value="value">{tr('指定值')}</option>
              {c.nullable && (!clone || !c.pk) && <option value="null">NULL</option>}
              {added && (!clone || locked || !required(c)) && <option value="default">{tr('默认值')}</option>}
            </select>
          </div>
        )
      })}
    </div>
  )
}
