import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, CopyPlus } from 'lucide-react'
import { rowCount, tr } from '../../../shared/i18n'
import type { Engine, Table } from '../../../shared/model'
import { message } from '../../api'
import { RowFields } from './GridModals'
import { recordNumber } from '../tools/gridCompare'
import type { GridRow } from '../gridSelection'
import { cloneEntries, CloneError, planClones, type CloneInputs, type RowEntry } from './rowClone'
import { Button, IconButton, Modal } from '../../primitives'
import { type TableTab } from '../../state'
import { stageMany } from '../../workbench'

type Props = {
  tab: TableTab
  table: Table
  engine: Engine
  page: GridRow[]
  hidden: Set<number>
  sources: GridRow[]
  close: (first?: number) => void
}
export function CloneRowsModal({ tab, table, engine, page, hidden, sources, close }: Props) {
  const [initial] = useState(tab)
  const [index, go] = useState(0)
  const [inputs, write] = useState<CloneInputs>(new Map())
  const [error, err] = useState('')
  const form = useRef<HTMLDivElement>(null)
  const failed = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (!error || failed.current === undefined) return
    const line = form.current?.querySelector<HTMLElement>(`[data-field="${failed.current}"]`)
    line?.scrollIntoView({ block: 'nearest' })
    line?.querySelector<HTMLElement>('input,textarea')?.focus({ preventScroll: true })
    failed.current = undefined
  })
  const row = sources[index]
  const data = cloneEntries(table, row, inputs.get(row.index))
  const unique = useMemo(
    () => new Set(table.indexes.filter((i) => i.unique && !i.primary).flatMap((i) => i.columns)),
    [table],
  )
  const label = (source: GridRow) => tr('源行') + ' #' + recordNumber(source, initial.browse.offset)
  function update(i: number, p: Partial<RowEntry>) {
    const overrides = new Map(inputs.get(row.index))
    overrides.set(i, { ...data[i], ...p })
    write(new Map(inputs).set(row.index, overrides))
    err('')
  }
  function save() {
    try {
      const plan = planClones(table, engine, page, sources, initial.edits, inputs)
      const staged = stageMany(initial, (prev) => {
        if (prev !== initial.edits) throw new Error(tr('表格已变化，请重新克隆。'))
        return plan.next
      })
      if (staged) close(plan.first)
      else err(tr('未能暂存，请检查连接状态和待提交的更改。'))
    } catch (e) {
      if (e instanceof CloneError) {
        go(e.source)
        err(label(sources[e.source]) + ' · ' + e.message)
        failed.current = e.field
      } else err(message(e))
    }
  }
  return (
    <Modal
      width={700}
      css="clone-dialog"
      title={tr('克隆行') + ' · ' + table.name}
      icon={CopyPlus}
      onClose={() => close()}
      footer={
        <>
          <span className="grow muted">{tr('仅暂存为新增行，可按 Ctrl+Z 一次撤销。')}</span>
          <Button onClick={() => close()}>{tr('取消')}</Button>
          <Button tone="primary" icon={Check} onClick={save}>
            {tr('暂存') + ' ' + rowCount(sources.length)}
          </Button>
        </>
      }
    >
      <div className="clone-bar">
        {sources.length === 1 ? (
          <strong>{label(row)}</strong>
        ) : (
          <>
            <IconButton
              small
              icon={ChevronLeft}
              title={tr('上一条源记录')}
              disabled={index === 0}
              onClick={() => {
                go(index - 1)
                err('')
              }}
            />
            <select
              value={index}
              aria-label={tr('源行')}
              onChange={(e) => {
                go(Number(e.target.value))
                err('')
              }}
            >
              {sources.map((r, i) => (
                <option key={r.index} value={i}>
                  {label(r)}
                  {inputs.has(r.index) ? ' *' : ''}
                </option>
              ))}
            </select>
            <IconButton
              small
              icon={ChevronRight}
              title={tr('下一条源记录')}
              disabled={index === sources.length - 1}
              onClick={() => {
                go(index + 1)
                err('')
              }}
            />
            <span className="muted">
              {index + 1} / {sources.length}
            </span>
          </>
        )}
        <span className="grow" />
        {hidden.size > 0 && <span className="clone-warning">{tr('包含 {0} 个隐藏列', hidden.size)}</span>}
      </div>
      <p className="clone-hint">
        {tr('复制整行当前值。自增列、生成列和二进制列交由数据库填充。')}
        {unique.size > 0 && ' ' + tr('请检查标为 UNIQUE 的列，避免唯一键冲突。')}
      </p>
      <div className="clone-form" ref={form} key={row.index}>
        <RowFields table={table} data={data} clone={{ hidden, unique }} added update={update} />
      </div>
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
    </Modal>
  )
}
