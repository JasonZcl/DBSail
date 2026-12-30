import { useState } from 'react'
import { flushSync } from 'react-dom'
import { FileCode2, Plus, RefreshCw, Save, TextCursorInput, Trash2 } from 'lucide-react'
import { snippet } from '@codemirror/autocomplete'
import {
  engines,
  engineNames,
  isNonSql,
  type TemplateDraft,
  type SqlTemplate,
  type Engine,
} from '../../shared/model'
import { tr, shortcut } from '../../shared/i18n'
import { templateIssue, templateSize } from '../../shared/sql/templates'
import { editor } from './editorBridge'
import { call, message } from '../api'
import { ask, activeTab, dismiss, profileBy, set, toast, useApp } from '../state'
import { Button, cx, Field, IconButton, Modal } from '../primitives'
import './templates.css'

const empty: TemplateDraft = { name: '', trigger: '', sql: '' }
const sample = 'SELECT ${columns}\nFROM ${table}\nWHERE ${condition};'
const applicable = (draft: TemplateDraft, engine?: Engine) => !draft.engine || draft.engine === engine
export default function Templates({ id }: { id: string }) {
  const tab = activeTab()
  const engine = tab?.id === id ? profileBy(tab.profile)?.engine : undefined
  const templates = useApp((s) => s.templates)
  const selected = () => {
    const v = editor.current
    if (!v || editor.tab !== id) return ''
    const { from, to } = v.state.selection.main
    return to > from && to - from <= templateSize ? v.state.sliceDoc(from, to) : ''
  }
  const [base, setBase] = useState<TemplateDraft>(() =>
    selected() ? { ...empty, sql: selected() } : (templates.find((t) => applicable(t, engine)) ?? empty),
  )
  const [draft, setDraft] = useState(base)
  const [filter, search] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const dirty =
    draft.name !== base.name ||
    draft.trigger !== base.trigger ||
    draft.sql !== base.sql ||
    draft.engine !== base.engine
  const list = templates.filter((t) =>
    [t.trigger, t.name, t.engine ? engineNames[t.engine] : ''].some((s) =>
      s.toLowerCase().includes(filter.trim().toLowerCase()),
    ),
  )
  function edit(changes: Partial<TemplateDraft>) {
    setDraft({ ...draft, ...changes })
    fail('')
  }
  async function mayLeave() {
    return (
      !busy &&
      (!dirty ||
        (await ask({ title: tr('放弃未保存的模板修改？'), accept: tr('放弃修改'), danger: true })) !==
          undefined)
    )
  }
  function reset(next: TemplateDraft) {
    setBase(next)
    setDraft(next)
    fail('')
  }
  async function change(next: TemplateDraft) {
    if (await mayLeave()) reset(next)
  }
  async function submit(action: 'save' | 'delete' | 'refresh') {
    if (action === 'refresh' && !(await mayLeave())) return
    if (
      action === 'delete' &&
      (await ask({ title: tr('删除模板「{0}」？', base.name), accept: tr('删除'), danger: true })) ===
        undefined
    )
      return
    const value = { ...draft, name: draft.name.trim(), trigger: draft.trigger.trim() }
    if (action === 'save') {
      const issue = templateIssue(value, templates)
      if (issue) return fail(issue)
    }
    wait(true)
    try {
      const next =
        action === 'save'
          ? await call('saveTemplate', value)
          : action === 'delete'
            ? await call('deleteTemplate', { id: base.id!, updated: base.updated! })
            : await call('templates')
      set({ templates: next })
      search('')
      reset(next.find((t) => t.id === draft.id) ?? next[0] ?? empty)
      if (action === 'save') toast(tr('已保存到个人模板'))
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  function insert(t: TemplateDraft) {
    const v = editor.current
    if (!v || editor.tab !== id || !applicable(t, engine)) return
    const { from, to } = v.state.selection.main
    // Restore the editor only after the dialog releases its focus trap.
    flushSync(dismiss)
    if (editor.current !== v) return
    v.focus()
    snippet(t.sql)(v, null, from, to)
  }
  const available = applicable(draft, engine)
  return (
    <Modal
      title={tr('个人 SQL 模板')}
      icon={FileCode2}
      width={802}
      css="templates-modal"
      onClose={async () => {
        if (await mayLeave()) dismiss()
      }}
      footer={
        <>
          {base.id && (
            <Button
              tone="ghost"
              className="danger-text"
              icon={Trash2}
              disabled={busy}
              onClick={() => submit('delete')}
            >
              {tr('删除')}
            </Button>
          )}
          <span className="grow" />
          <Button
            icon={Save}
            tone={dirty ? 'primary' : 'soft'}
            disabled={busy || (!dirty && !!draft.id)}
            onClick={() => submit('save')}
          >
            {tr('保存模板')}
          </Button>
          <Button
            icon={TextCursorInput}
            tone={dirty ? 'soft' : 'primary'}
            disabled={busy || dirty || !available || !draft.sql.trim()}
            onClick={() => insert(draft)}
          >
            {tr('插入编辑器')}
          </Button>
        </>
      }
    >
      <div className="templates-layout">
        <div className="templates-sidebar">
          <div className="templates-actions">
            <Button icon={Plus} small disabled={busy} onClick={() => change({ ...empty, sql: selected() })}>
              {tr('新建模板')}
            </Button>
            <IconButton
              icon={RefreshCw}
              small
              disabled={busy}
              title={tr('刷新模板列表')}
              onClick={() => submit('refresh')}
            />
          </div>
          <input
            type="search"
            aria-label={tr('搜索模板')}
            placeholder={tr('搜索模板')}
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <div className="templates-list">
            {list.map((t: SqlTemplate) => (
              <button
                key={t.id}
                type="button"
                className={cx(t.id === draft.id && 'current')}
                disabled={busy}
                onClick={() => change(t)}
              >
                <b>{t.name}</b>
                <span>
                  <code>{t.trigger}</code> · {t.engine ? engineNames[t.engine] : tr('通用')}
                </span>
              </button>
            ))}
            {!list.length && (
              <p>{filter ? tr('没有匹配的模板') : tr('选中 SQL 后打开此窗口，可直接用选区创建模板。')}</p>
            )}
          </div>
        </div>
        <div className="template-details">
          <div className="templates-meta">
            <Field label={tr('模板名称')}>
              <input
                disabled={busy}
                maxLength={80}
                value={draft.name}
                onChange={(e) => edit({ name: e.target.value })}
                placeholder={tr('按条件查询')}
              />
            </Field>
            <Field label={tr('补全缩写')}>
              <input
                disabled={busy}
                maxLength={32}
                value={draft.trigger}
                onChange={(e) => edit({ trigger: e.target.value })}
                placeholder="qwhere"
                spellCheck={false}
              />
            </Field>
            <Field label={tr('适用范围')}>
              <select
                disabled={busy}
                value={draft.engine ?? ''}
                onChange={(e) => edit({ engine: (e.target.value || undefined) as Engine | undefined })}
              >
                <option value="">{tr('全部 SQL 数据库')}</option>
                {engines
                  .filter((e) => !isNonSql(e))
                  .map((e) => (
                    <option key={e} value={e}>
                      {engineNames[e]}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
          <Field label={tr('模板内容')}>
            <textarea
              disabled={busy}
              rows={8}
              value={draft.sql}
              placeholder={sample}
              spellCheck={false}
              maxLength={templateSize}
              onChange={(e) => edit({ sql: e.target.value })}
            />
          </Field>
          <div className="templates-actions">
            <Button tone="ghost" small disabled={busy || !!draft.sql} onClick={() => edit({ sql: sample })}>
              {tr('填入示例')}
            </Button>
            <span>
              {draft.sql.length} / {templateSize}
            </span>
          </div>
          <p>
            {tr(
              '在编辑器中输入缩写，按 {0} 选择模板。用 ${名称} 标记占位符，按 Tab 切换，同名位置同步编辑。',
              shortcut('Ctrl Space'),
            )}
          </p>
          <p>{tr('模板仅对自己可见，请勿保存密码。插入后不会执行 SQL。')}</p>
          {!available && <p className="warning">{tr('此模板不适用于当前数据库')}</p>}
          {error && (
            <p role="alert" className="inline-error">
              {error}
            </p>
          )}
        </div>
      </div>
    </Modal>
  )
}
