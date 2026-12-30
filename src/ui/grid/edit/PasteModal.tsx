import { tr } from '../../../shared/i18n'
import { useMemo, useState } from 'react'
import { ClipboardPaste, Check, ArrowRight } from 'lucide-react'
import type { Cell, Table } from '../../../shared/model'
import { Button, Field, Modal, Toggle } from '../../primitives'
import { message } from '../../api'
import { canPaste, parseTsv, planPaste, type PasteOptions } from './gridPaste'
import { type TableTab, toast } from '../../state'
import { stageMany } from '../../workbench'

type Props = {
  tab: TableTab
  table: Table
  text: string
  indices: number[]
  visible: number[]
  exact: boolean
  selectedWidth?: number
  selected?: number
  close: (insert?: boolean) => void
}
const format = (v?: Cell) =>
  v === undefined ? 'DEFAULT' : v === null ? 'NULL' : v === '' ? tr('空字符串') : String(v)
function Value({ value }: { value?: Cell }) {
  return (
    <span className={value == null || value === '' ? 'special' : ''} title={format(value).slice(0, 4000)}>
      {format(value).slice(0, 200)}
    </span>
  )
}
export function PasteModal({
  tab,
  table,
  text,
  indices,
  visible,
  exact,
  selected,
  selectedWidth,
  close,
}: Props) {
  const [raw, change] = useState(text)
  const [header, skip] = useState(false)
  const [empty, empties] = useState<PasteOptions['empty']>('text')
  const [insert, adding] = useState(indices.length === 0)
  const [start, choose] = useState<number | undefined>(selected)
  const first =
    visible.find((i) => canPaste(table.columns[i], insert) && !table.columns[i].auto) ??
    visible.find((i) => canPaste(table.columns[i], insert))
  const origin = start !== undefined && visible.includes(start) ? start : (first ?? -1)
  const result = useMemo(() => {
    if (!raw) return {}
    try {
      const rows = parseTsv(raw)
      const plan = planPaste(table, tab.page!.rows, tab.edits, header ? rows.slice(1) : rows, {
        mode: insert ? 'insert' : 'update',
        empty,
        indices,
        columns: visible,
        start: origin,
        exact,
        selectedWidth,
      })
      return { plan }
    } catch (e) {
      return { error: message(e) }
    }
  }, [tab.edits, tab.page, table, raw, indices, visible, header, insert, empty, origin, exact, selectedWidth])
  const plan = result.plan
  const save = () => {
    if (!plan?.changed) return
    if (
      !stageMany(tab, (prev) => {
        if (prev !== tab.edits) throw new Error(tr('表格修改已变化，请重新粘贴。'))
        return plan.next
      })
    )
      return
    toast(
      tr('已暂存 ') + plan.count + tr(' 行，共 ') + plan.changed + tr(' 个单元格。可按 Ctrl+Z 撤销。'),
      'ok',
    )
    close(insert)
  }
  return (
    <Modal
      icon={ClipboardPaste}
      title={tr('粘贴表格数据 · ') + table.name}
      width={720}
      onClose={() => close()}
      footer={
        <>
          <small className="grow">
            {plan
              ? tr('将暂存 ') + plan.count + tr(' 行 · ') + plan.changed + tr(' 个单元格')
              : tr('暂存后可预览 SQL 并撤销')}
          </small>
          <Button onClick={() => close()}>{tr('取消')}</Button>
          <Button tone="primary" icon={Check} disabled={!plan?.changed} onClick={save}>
            {tr('暂存粘贴')}
          </Button>
        </>
      }
    >
      <div className="column exchange-form paste-form">
        <div className="paste-settings">
          <Field label={tr('写入方式')}>
            <select
              value={insert ? 'insert' : 'update'}
              onChange={(e) => {
                adding(e.target.value === 'insert')
                choose(e.target.value === 'insert' ? undefined : selected)
              }}
            >
              <option value="update" disabled={!indices.length}>
                {exact ? tr('替换选中的 ') + indices.length + tr(' 行') : tr('从当前单元格向下替换')}
              </option>
              <option value="insert">{tr('新增记录')}</option>
            </select>
          </Field>
          <Field label={tr('起始字段')}>
            <select
              disabled={!!selectedWidth && !insert}
              value={origin}
              onChange={(e) => choose(Number(e.target.value))}
            >
              {origin === -1 && <option value="-1">{tr('无可用字段')}</option>}
              {visible.map((i) => (
                <option value={i} disabled={!canPaste(table.columns[i], insert)} key={i}>
                  {table.columns[i].name} · {table.columns[i].type}
                </option>
              ))}
            </select>
          </Field>
          <Field label={tr('空单元格')}>
            <select value={empty} onChange={(e) => empties(e.target.value as PasteOptions['empty'])}>
              <option value="text">{tr('用空字符串')}</option>
              <option value="null">{tr('写入 NULL')}</option>
              <option value="skip">{insert ? tr('保留默认值') : tr('跳过，不修改')}</option>
            </select>
          </Field>
        </div>
        <Field label={tr('粘贴内容')}>
          <textarea
            spellCheck={false}
            rows={4}
            autoFocus={!text}
            value={raw}
            onChange={(e) => change(e.target.value)}
            placeholder={tr('在此按 Ctrl + V 粘贴 Excel 或其他表格复制的内容，使用制表符分列。')}
          />
        </Field>
        <Toggle
          label={tr('跳过首行表头')}
          checked={header}
          onChange={skip}
          description={tr('按可见字段顺序逐列匹配，隐藏列不参与。')}
        />
        {result.error && (
          <div role="alert" className="inline-error">
            {result.error}
          </div>
        )}
        {plan && (
          <>
            <h4>
              {tr('写入预览')}
              <small>
                {tr('共 ')}
                {plan.total} {tr('行 × ')}
                {plan.fields.length} {tr('列')}
                {plan.total > 10 ? tr('，展示前 10 行') : ''}
                {!plan.changed ? tr('，数据没有变化') : ''}
              </small>
            </h4>
            <div className="paste-preview">
              <table>
                <thead>
                  <tr>
                    <th>{tr('行号')}</th>
                    {plan.fields.map((f) => (
                      <th key={f.name} title={f.name}>
                        {f.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {plan.sample.map((row, i) => (
                    <tr key={i}>
                      <th>
                        {insert
                          ? tr('新增 ') + (i + 1)
                          : row.index < 0
                            ? tr('草稿 ') + -row.index
                            : tab.browse.offset + row.index + 1}
                      </th>
                      {row.after.map((v, j) => {
                        const old = row.before[j],
                          changed = old !== v && (old == null || v == null || String(old) !== String(v))
                        return (
                          <td key={j} className={changed ? 'paste-new' : ''}>
                            <div>
                              {!insert && changed && (
                                <>
                                  <Value value={old} />
                                  <ArrowRight size={13} />
                                </>
                              )}
                              <Value value={v} />
                            </div>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
