import { useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronUp, RotateCcw, X } from 'lucide-react'
import { tr } from '../../shared/i18n'
import { MAX_SORT_COLUMNS, type Field } from '../../shared/model'
import { Button, IconButton, Modal } from '../primitives'
import type { SortKey } from './gridLogic'

type Props = {
  fields: Field[]
  hidden: Set<number>
  value: SortKey[]
  local: boolean
  close: () => void
  submit: (keys: SortKey[]) => void
}

export function SortModal({ fields, hidden, value, local, close, submit }: Props) {
  const [keys, setKeys] = useState(value)
  const used = new Set(keys.map((key) => key.index))
  const label = (i: number) => fields[i].name + (hidden.has(i) ? tr('（已隐藏）') : '')
  function move(i: number, step: number) {
    const next = keys.slice()
    const [key] = next.splice(i, 1)
    next.splice(i + step, 0, key)
    setKeys(next)
  }
  return (
    <Modal
      title={tr('多列排序')}
      icon={ArrowUpDown}
      width={552}
      onClose={close}
      footer={
        <>
          <Button tone="ghost" icon={RotateCcw} disabled={!keys.length} onClick={() => setKeys([])}>
            {tr('清除排序')}
          </Button>
          <span className="grow" />
          <Button onClick={close}>{tr('取消')}</Button>
          <Button tone="primary" onClick={() => submit(keys)}>
            {tr('应用排序')}
          </Button>
        </>
      }
    >
      <div className="sort-editor">
        <p className="explain">
          {local
            ? tr('按优先级排列已加载的结果，不会重新执行 SQL。')
            : tr('按优先级在数据库中排序，应用后返回第一页。')}
        </p>
        <select
          aria-label={tr('添加排序字段')}
          value=""
          disabled={keys.length >= Math.min(fields.length, MAX_SORT_COLUMNS)}
          onChange={(e) => {
            if (e.target.value) setKeys([...keys, { index: Number(e.target.value), desc: false }])
          }}
        >
          <option disabled value="">
            {keys.length >= MAX_SORT_COLUMNS
              ? tr('最多按 {0} 列排序。', MAX_SORT_COLUMNS)
              : tr('添加排序字段')}
          </option>
          {fields.map((field, i) => (
            <option key={i} value={i} disabled={used.has(i)}>
              {label(i)} · {field.type}
            </option>
          ))}
        </select>
        <div className="sort-list">
          {!keys.length && <span className="muted">{tr('默认排序')}</span>}
          {keys.map(({ index, desc }, i) => (
            <div className="sort-line" key={index}>
              <span className="muted">{i + 1}</span>
              <span className="truncate" title={label(index)}>
                {label(index)}
              </span>
              <Button
                small
                icon={desc ? ArrowDown : ArrowUp}
                title={tr('切换排序方向') + ' · ' + label(index)}
                onClick={() => setKeys(keys.map((key, k) => (k === i ? { index, desc: !desc } : key)))}
              >
                {desc ? tr('降序') : tr('升序')}
              </Button>
              <IconButton
                small
                icon={ChevronUp}
                title={tr('上移') + ' · ' + label(index)}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              />
              <IconButton
                small
                icon={ChevronDown}
                title={tr('下移') + ' · ' + label(index)}
                disabled={i + 1 === keys.length}
                onClick={() => move(i, 1)}
              />
              <IconButton
                small
                icon={X}
                title={tr('移除') + ' · ' + label(index)}
                onClick={() => setKeys(keys.filter((_, k) => k !== i))}
              />
            </div>
          ))}
        </div>
        <small className="muted">
          {tr('按住 Shift 点击列头可追加排序，再次点击切换降序，第三次移除该列。')}
        </small>
      </div>
    </Modal>
  )
}
