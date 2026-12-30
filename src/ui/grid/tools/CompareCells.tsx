import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  ArrowUp,
  ArrowDown,
  Braces,
  Copy,
  Diff,
  LocateFixed,
  MapPin,
  Pilcrow,
} from 'lucide-react'
import { tr } from '../../../shared/i18n'
import { formatJson } from '../../../shared/jsonText'
import { Button, IconButton, Modal, cx } from '../../primitives'
import { copyText } from '../../state'
import type { Block } from '../gridSelection'
import {
  cellDifferences,
  fieldName,
  recordNumber,
  sameValue,
  valueAt,
  type Address,
  type Pair,
} from './gridCompare'

type Props = {
  page: Block
  initial: Pair
  offset: number
  close: () => void
  locate: (address: Address) => void
}

function renderText(text: string, spaces: boolean) {
  return spaces
    ? text.replace(/[ \n\t\r]/g, (c) => (c === ' ' ? '·' : c === '\t' ? '→\t' : c === '\r' ? '␍' : '↵\n'))
    : text
}

export function CompareCells({ page, initial, offset, close, locate }: Props) {
  const [pair, set] = useState(initial)
  const [pretty, format] = useState(false)
  const [spaces, show] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const raw = useMemo(() => pair.map(({ row, field }) => valueAt(row, field)), [pair])
  const same = sameValue(raw[0], raw[1])
  const formatted = useMemo(
    () => raw.map(({ text }) => (/^\s*[[{]/.test(text) ? formatJson(text) : text)),
    [raw],
  )
  const canFormat = formatted.some((s, i) => s !== raw[i].text)
  const texts = useMemo(() => (pretty ? formatted : raw.map((v) => v.text)), [pretty, raw, formatted])
  const changes = useMemo(() => (same === false ? cellDifferences(texts[0], texts[1]) : []), [texts, same])
  const [position, move] = useState(0)
  const diff = changes.length > 0
  function jump(index: number) {
    if (!diff) return
    const next = (index + changes.length) % changes.length
    move(next)
    for (const mark of root.current!.querySelectorAll(`mark[data-change="${next}"]`))
      mark.scrollIntoView({ block: 'center', inline: 'nearest' })
  }
  useLayoutEffect(() => {
    for (const el of root.current!.querySelectorAll('pre')) el.scrollTop = 0
    move(0)
    jump(0)
  }, [changes])
  useLayoutEffect(() => {
    jump(position)
  }, [spaces])
  function pick(side: number, change: Partial<Address>) {
    const next: Pair = [...pair]
    next[side] = { ...pair[side], ...change }
    set(next)
  }
  return (
    <Modal
      title={tr('比较单元格')}
      icon={Diff}
      css="compare-cells"
      width={960}
      onClose={close}
      footer={
        <>
          <span className="grow muted">{tr('比较当前页原始值，包含暂存更改。')}</span>
          <Button onClick={close}>{tr('关闭')}</Button>
        </>
      }
    >
      <div className="compare-actions">
        <strong
          role="status"
          className={cx('compare-result', same === undefined ? 'muted' : same ? 'same' : 'different')}
        >
          {same === undefined ? tr('无法比较二进制预览') : same ? tr('值相同') : tr('值不同')}
        </strong>
        {same === false && !diff && (
          <span className="muted truncate">
            {raw[0].text === raw[1].text ? tr('值类型不同') : tr('格式化后文本相同')}
          </span>
        )}
        <span className="grow" />
        <IconButton
          small
          title={tr('交换两侧')}
          icon={ArrowLeftRight}
          onClick={() => set([pair[1], pair[0]])}
        />
        <IconButton
          small
          title={tr('显示空白字符')}
          icon={Pilcrow}
          aria-pressed={spaces}
          tone={spaces ? 'soft' : 'ghost'}
          onClick={() => show(!spaces)}
        />
        <IconButton
          small
          title={tr('格式化 JSON')}
          icon={Braces}
          aria-pressed={pretty && canFormat}
          tone={pretty && canFormat ? 'soft' : 'ghost'}
          disabled={!canFormat}
          onClick={() => format(!pretty)}
        />
        {changes.length > 1 && (
          <>
            <IconButton small icon={ArrowUp} title={tr('上一个差异')} onClick={() => jump(position - 1)} />
            <span className="diff-position">
              {position + 1} / {changes.length}
            </span>
            <IconButton small icon={ArrowDown} title={tr('下一个差异')} onClick={() => jump(position + 1)} />
          </>
        )}
        <Button small icon={LocateFixed} onClick={() => jump(position)} disabled={!diff}>
          {tr('定位差异')}
        </Button>
      </div>
      <div ref={root} className="compare-sides">
        {pair.map(({ row, field }, i) => {
          const value = raw[i],
            text = texts[i]
          const side = i ? tr('右侧') : tr('左侧')
          const special = ['null', 'default', 'blank', 'binary'].includes(value.kind)
          const kind =
            value.kind === 'number' ? tr('数值') : value.kind === 'boolean' ? tr('布尔值') : tr('文本')
          return (
            <section key={i} aria-label={side}>
              <div className="compare-choices">
                <select
                  value={row.index}
                  aria-label={side + ' · ' + tr('行号')}
                  onChange={(e) =>
                    pick(i, { row: page.rows.find((r) => r.index === Number(e.target.value))! })
                  }
                >
                  {page.rows.map((r) => (
                    <option value={r.index} key={r.index}>
                      # {recordNumber(r, offset)}
                    </option>
                  ))}
                </select>
                <select
                  value={field.i}
                  aria-label={side + ' · ' + tr('字段')}
                  onChange={(e) =>
                    pick(i, { field: page.fields.find((f) => f.i === Number(e.target.value))! })
                  }
                >
                  {page.fields.map((f) => (
                    <option key={f.i} value={f.i}>
                      {fieldName(f)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="compare-metadata">
                <span className="grow truncate">
                  {[field.type, special ? (value.kind === 'blank' ? tr('空字符串') : value.text) : kind]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <IconButton
                  small
                  title={tr('在表格中定位')}
                  icon={MapPin}
                  onClick={() => locate({ row, field })}
                />
                <IconButton
                  small
                  icon={Copy}
                  disabled={value.kind === 'binary'}
                  title={tr('复制原始值')}
                  onClick={() => void copyText(value.text)}
                />
              </div>
              <pre tabIndex={0} className={cx(special && 'special-value')}>
                {special ? (
                  <span>{value.kind === 'blank' ? tr('空字符串') : value.text}</span>
                ) : diff ? (
                  <>
                    {changes.map((part, k) => {
                      const [a, b] = part[i]
                      const prev = k ? changes[k - 1][i][1] : 0
                      return (
                        <Fragment key={k}>
                          {renderText(text.slice(prev, a), spaces)}
                          <mark data-change={k} aria-current={k === position}>
                            {renderText(text.slice(a, b), spaces)}
                          </mark>
                        </Fragment>
                      )
                    })}
                    {renderText(text.slice(changes.at(-1)![i][1]), spaces)}
                  </>
                ) : (
                  renderText(text, spaces)
                )}
              </pre>
            </section>
          )
        })}
      </div>
    </Modal>
  )
}
