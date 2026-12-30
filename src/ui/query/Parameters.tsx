import { tr } from '../../shared/i18n'
import { useState } from 'react'
import { Braces, Play } from 'lucide-react'
import type { Cell } from '../../shared/model'
import { dismiss, type Modal as ModalState } from '../state'
import { Button, Modal } from '../primitives'
import { message } from '../api'

const kinds = {
  get text() {
    return tr('文本')
  },
  get number() {
    return tr('数字')
  },
  get boolean() {
    return tr('布尔值')
  },
  null: 'NULL',
}
type Input = { type: keyof typeof kinds; text: string }
function value(name: string, data: Input): Cell {
  switch (data.type) {
    case 'null':
      return null
    case 'boolean':
      return data.text === 'true'
    case 'text':
      return data.text
    case 'number': {
      const n = Number(data.text.trim())
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(data.text.trim()) || !Number.isFinite(n))
        throw new Error(tr('请为 :') + name + tr(' 填写数字'))
      if (Number.isInteger(n) && !Number.isSafeInteger(n))
        throw new Error(':' + name + tr(' 超出安全整数范围，请改用文本传入精确值'))
      return n
    }
  }
}
export default function Parameters({ modal }: { modal: Extract<ModalState, { kind: 'parameters' }> }) {
  const [input, change] = useState<Input[]>(() => modal.names.map(() => ({ type: 'text', text: '' })))
  const [error, showError] = useState('')
  function update(i: number, data: Partial<Input>) {
    change((old) => old.map((v, j) => (i === j ? { ...v, ...data } : v)))
    showError('')
  }
  function submit() {
    try {
      const params = modal.names.map((name, i) => ({ name, value: value(name, input[i]) }))
      modal.resolve(params)
      dismiss()
    } catch (err) {
      showError(message(err))
    }
  }
  function cancel() {
    modal.resolve(undefined)
    dismiss()
  }
  return (
    <Modal
      title={tr('填写 SQL 参数')}
      icon={Braces}
      width={575}
      onClose={cancel}
      footer={
        <>
          <span className="grow muted truncate">
            {modal.label} · {input.length} {tr('个参数')}
          </span>
          <Button onClick={cancel}>{tr('取消')}</Button>
          <Button tone="primary" icon={Play} onClick={submit}>
            {tr('继续执行')}
          </Button>
        </>
      }
    >
      <p className="muted">
        {tr('使用驱动绑定参数值。历史记录保留参数名。长整数和精确小数建议以文本传入。')}
      </p>
      <div className="params-list">
        {input.map((item, i) => {
          const name = modal.names[i]
          return (
            <div key={name}>
              <code className="truncate" title={name}>
                :{name}
              </code>
              <select
                aria-label={tr('类型 ') + name}
                value={item.type}
                onChange={(e) => update(i, { type: e.target.value as Input['type'], text: '' })}
              >
                {Object.entries(kinds).map(([key, label]) => (
                  <option value={key} key={key}>
                    {label}
                  </option>
                ))}
              </select>
              {item.type === 'boolean' ? (
                <select
                  aria-label={tr('参数 ') + name}
                  value={item.text || 'false'}
                  onChange={(e) => update(i, { text: e.target.value })}
                >
                  <option value="false">false</option>
                  <option value="true">true</option>
                </select>
              ) : (
                <input
                  autoComplete="off"
                  autoFocus={i === 0}
                  disabled={item.type === 'null'}
                  aria-label={tr('参数 ') + name}
                  placeholder={
                    item.type === 'null' ? 'NULL' : item.type === 'text' ? tr('留空表示空字符串') : tr('数值')
                  }
                  value={item.text}
                  onChange={(e) => update(i, { text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.ctrlKey && !e.nativeEvent.isComposing) submit()
                  }}
                />
              )}
            </div>
          )
        })}
      </div>
      {error && <p className="inline-error">{error}</p>}
    </Modal>
  )
}
