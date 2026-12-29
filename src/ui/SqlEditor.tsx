import { useLanguage } from './appearance'
import { tr } from '../shared/i18n'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { EditorState, StateEffect, type Extension } from '@codemirror/state'
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  hoverTooltip,
  keymap,
  lineNumbers,
  rectangularSelection,
  crosshairCursor,
  placeholder,
} from '@codemirror/view'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
  HighlightStyle,
  indentUnit,
} from '@codemirror/language'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  snippetCompletion,
  snippet,
  type CompletionContext,
  type Completion,
} from '@codemirror/autocomplete'
import { linter, setDiagnostics, type Diagnostic } from '@codemirror/lint'
import { sql } from '@codemirror/lang-sql'
import { analyze, dialects } from './analysis'
import { tags } from '@lezer/highlight'
import { isNonSql, isOceanBase, isPg, type Catalog, type Engine, type Table } from '../shared/model'
import { relations, joinCondition } from '../shared/joins'
import { quote, tableName, limitSelect, splitSql, warning } from '../shared/sql'
import { editor } from './editorBridge'
import { activeTab, get, patchTab, profileBy, report, set, toast, useApp, type ScriptTab } from './state'
import { openTable } from './workbench'

const style = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: 'var(--sql-key)', fontWeight: '600' },
  { tag: tags.comment, color: 'var(--sql-comment)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--sql-string)' },
  { tag: [tags.number, tags.bool, tags.null, tags.literal], color: 'var(--sql-value)' },
  {
    tag: [tags.typeName, tags.propertyName, tags.function(tags.variableName), tags.standard(tags.name)],
    color: 'var(--sql-fn)',
  },
  { tag: [tags.name, tags.variableName], color: 'var(--sql-name)' },
  { tag: [tags.punctuation, tags.operator], color: 'var(--sql-punc)' },
])
const phrases = {
  get Find() {
    return tr('查找')
  },
  get Replace() {
    return tr('替换')
  },
  get next() {
    return tr('下一个')
  },
  get previous() {
    return tr('上一个')
  },
  get replace() {
    return tr('替换')
  },
  get 'replace all'() {
    return tr('全部替换')
  },
  get all() {
    return tr('全部')
  },
  get 'match case'() {
    return tr('区分大小写')
  },
  get regexp() {
    return tr('正则表达式')
  },
  get 'by word'() {
    return tr('全词匹配')
  },
  get close() {
    return tr('关闭')
  },
  get 'fold line'() {
    return tr('折叠行')
  },
  get 'unfold line'() {
    return tr('展开行')
  },
  get 'No diagnostics'() {
    return tr('无诊断')
  },
  get 'Go to line'() {
    return tr('转到行')
  },
  get go() {
    return tr('前往')
  },
  get 'Selection deleted'() {
    return tr('已删除选区')
  },
}
const theme = EditorView.theme({
  '&': { height: '100%', background: 'var(--surface)', color: 'var(--text)', fontSize: 'var(--editor-size)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.74', overflow: 'auto' },
  '.cm-content': { padding: '12px 0 28px', caretColor: 'var(--text)' },
  '.cm-gutters': {
    background: 'var(--surface)',
    borderRight: '1px solid var(--subline)',
    color: 'var(--faint)',
    paddingLeft: '8px',
    userSelect: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': { fontSize: '0.88em', minWidth: '32px', padding: '0 7px 0 4px' },
  '.cm-foldGutter': { width: '18px' },
  '.cm-line': { paddingLeft: '17px' },
  '.cm-activeLine,.cm-activeLineGutter': { backgroundColor: 'var(--code-line)' },
  '.cm-activeLineGutter': { color: 'var(--accent)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--selection)',
  },
  '.cm-selectionMatch': { backgroundColor: 'var(--focusbg)' },
  '.cm-matchingBracket': {
    color: 'var(--accent)',
    background: 'var(--focusbg)',
    outline: '1px solid var(--accent)',
  },
  '.cm-tooltip': {
    background: 'var(--surface)',
    border: '1px solid var(--line)',
    boxShadow: 'var(--shadow)',
    borderRadius: '7px',
    overflow: 'hidden',
    color: 'var(--text)',
  },
  '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--mono)', fontSize: '13px', maxHeight: '235px' },
  '.cm-tooltip-autocomplete ul li': { padding: '4px 9px', display: 'flex', alignItems: 'center', gap: '5px' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--accentbg)',
    color: 'var(--accent)',
  },
  '.cm-completionDetail': {
    fontStyle: 'normal',
    fontSize: '11px',
    marginLeft: 'auto',
    paddingLeft: '16px',
    color: 'var(--muted)',
  },
  '.cm-panels': { background: 'var(--panel)', color: 'var(--text)', borderColor: 'var(--line)' },
  '.cm-search input, .cm-search button': {
    fontFamily: 'var(--sans)',
    fontSize: '12px',
    border: '1px solid var(--line)',
    borderRadius: '4px',
    background: 'var(--surface)',
    color: 'var(--text)',
  },
  '.cm-panel.cm-search': { padding: '5px 12px', fontSize: '12px' },
  '.cm-placeholder': { color: 'var(--faint)' },
})
const columnOptions = (table: Table, engine: Engine) =>
  table.columns.map((c) => ({
    label: c.name,
    apply: engine === 'oracle' || engine === 'sqlserver' ? quote(engine, c.name) : undefined,
    type: c.pk ? 'constant' : 'property',
    detail: (c.pk ? 'PK · ' : '') + c.type,
    info: c.comment || undefined,
  }))
const kw = new Set([
  'on',
  'where',
  'left',
  'right',
  'inner',
  'outer',
  'cross',
  'join',
  'group',
  'order',
  'limit',
  'set',
  'union',
  'using',
  'having',
  'full',
  'returning',
  'as',
  'offset',
  'values',
])
function aliases(source: string, tables: Table[]) {
  const map = new Map<string, Table>()
  const pattern =
    /\b(?:from|join|update|into)\s+(?:[\p{L}\w"`\[\]]+\.)?["`\[]?([\p{L}\w$]+)["`\]]?(?:\s+(?:as\s+)?([\p{L}\w$]+))?/giu
  for (const m of source.matchAll(pattern)) {
    const t = tables.find((t) => t.name.toLowerCase() === m[1].toLowerCase())
    if (t) {
      map.set(t.name.toLowerCase(), t)
      if (m[2] && !kw.has(m[2].toLowerCase())) map.set(m[2].toLowerCase(), t)
    }
  }
  return map
}
export function schemaHints(text: string, before: string, tables: Table[], engine: Engine): Completion[] {
  const refs = aliases(text, tables)
  const prefix = /([\w$]+)\.\w*$/.exec(before)
  if (prefix) {
    const t =
      refs.get(prefix[1].toLowerCase()) ||
      tables.find((t) => t.name.toLowerCase() === prefix[1].toLowerCase())
    return t ? columnOptions(t, engine) : []
  }
  if (/\bjoin\s+[\w$]*$/i.test(before)) {
    const opts: Completion[] = []
    const q = (s: string) => tableName(engine, s, tables.find((t) => t.name === s)?.schema)
    const links = relations(tables)
    for (const origin of new Set(refs.values())) {
      const alias = [...refs.entries()].filter(([, t]) => t === origin).at(-1)?.[0] ?? origin.name
      const current =
        alias === origin.name.toLowerCase() ? origin.name : engine === 'oracle' ? alias.toUpperCase() : alias
      for (const r of links) {
        if (r.from !== origin.name && r.to !== origin.name) continue
        if (r.from === r.to) continue
        const other = r.from === origin.name ? r.to : r.from
        const left = r.from === origin.name ? current : other,
          right = r.from === origin.name ? other : current
        opts.push({
          label: other + ' ON ' + joinCondition(r, left, right),
          type: 'class',
          detail: tr('外键关联'),
          boost: 90,
          apply: q(other) + ' ON ' + joinCondition(r, left, right, engine),
        })
      }
    }
    return opts
  }
  const names = new Map<string, Completion>()
  for (const table of new Set(refs.values()))
    for (const f of columnOptions(table, engine))
      names.set(f.label, { ...f, detail: table.name + ' · ' + f.detail, boost: 12 })
  return [...names.values()]
}
function language(engine: Engine, catalog?: Catalog): Extension {
  const tables = catalog?.tables ?? []
  if (isNonSql(engine)) return []
  const dialect = dialects[engine]
  const columns = Object.fromEntries(
    tables.map((t) => [
      t.name,
      {
        self: {
          label: t.name,
          apply:
            engine === 'oracle' || engine === 'sqlserver' ? tableName(engine, t.name, t.schema) : undefined,
          type: 'class',
          detail: t.kind === 'table' ? tr('表') : tr('视图'),
          boost: 8,
        },
        children: columnOptions(t, engine),
      },
    ]),
  )
  const builtins = [
    snippetCompletion(limitSelect(engine, 'SELECT ${*} FROM ${table} WHERE ${condition}', 100) + ';', {
      label: 'sel',
      detail: tr('查询模板'),
      type: 'snippet',
    }),
    snippetCompletion('INSERT INTO ${table} (${columns}) VALUES (${values});', {
      label: 'ins',
      detail: tr('插入模板'),
      type: 'snippet',
    }),
    snippetCompletion('UPDATE ${table} SET ${column} = ${value} WHERE ${id} = ${key};', {
      label: 'upd',
      detail: tr('更新模板'),
      type: 'snippet',
    }),
  ]
  const source = (ctx: CompletionContext) => {
    const word = ctx.matchBefore(/[\w$\u4e00-\u9fff]*/)
    if (!word) return null
    const before = ctx.state.sliceDoc(Math.max(0, ctx.pos - 4000), ctx.pos)
    if (word.from === word.to && !ctx.explicit && !/(?:\.|JOIN\s+)$/i.test(before)) return null
    const text = ctx.state.sliceDoc(Math.max(0, ctx.pos - 5000), ctx.pos + 2500)
    const options = schemaHints(text, before, tables, engine)
    if (!before.endsWith('.')) {
      for (const t of get().templates) {
        if (t.engine && engine !== t.engine) continue
        // Parse the chosen template once, never the whole library while typing.
        options.push({
          label: t.trigger,
          detail: t.name,
          type: 'snippet',
          boost: 18,
          apply: (view, completion, from, to) => snippet(t.sql)(view, completion, from, to),
        })
      }
      options.push(...builtins)
    }
    return { from: word.from, options, validFor: /^[\w$\u4e00-\u9fff]*$/ }
  }
  return [
    sql({ dialect, schema: columns, upperCaseKeywords: true }),
    dialect.language.data.of({ autocomplete: source }),
  ]
}
function tableAt(v: EditorView, pos: number, tables: Table[]) {
  const word = v.state.wordAt(pos)
  if (!word) return
  const n = v.state.sliceDoc(word.from, word.to).toLowerCase()
  const t =
    tables.find((t) => t.name.toLowerCase() === n) ||
    aliases(v.state.sliceDoc(Math.max(pos - 4000, 0), pos + 3000), tables).get(n)
  if (t) return { word, t }
}
export async function formatSql() {
  const tab = activeTab(),
    v = editor.current
  if (!tab || tab.kind !== 'sql' || !v || editor.tab !== tab.id) return
  const engine = profileBy(tab.profile)?.engine ?? 'sqlite'
  if (isNonSql(engine)) return
  const sel = v.state.selection.main
  const from = sel.empty ? 0 : sel.from,
    to = sel.empty ? v.state.doc.length : sel.to
  const text = v.state.sliceDoc(from, to)
  if (!text.trim()) return
  try {
    const { format } = await import('sql-formatter')
    const formatted = format(text, {
      language:
        engine === 'firebird'
          ? 'sql'
          : isPg(engine) || engine === 'questdb'
            ? 'postgresql'
            : engine === 'sqlserver'
              ? 'transactsql'
              : engine === 'oracle'
                ? 'plsql'
                : isOceanBase(engine)
                  ? 'mysql'
                  : engine,
      // ClickHouse's keyword list includes valid case-sensitive identifiers such as name.
      keywordCase: engine === 'clickhouse' ? 'preserve' : 'upper',
      tabWidth: 2,
      linesBetweenQueries: 1,
      paramTypes: { named: [':'] },
    })
    if (editor.current !== v || v.state.sliceDoc(from, to) !== text) return
    v.dispatch({
      changes: { from, to, insert: formatted },
      selection: { anchor: from, head: sel.empty ? from : from + formatted.length },
      scrollIntoView: true,
    })
    v.focus()
  } catch (e) {
    report(e)
  }
}
export function jumpToTable() {
  const t = activeTab(),
    v = editor.current
  if (!t || !v) return
  const match = tableAt(v, v.state.selection.main.head, get().catalogs[t.profile]?.tables ?? [])
  if (match) void openTable(t.profile, match.t.name, 'columns')
  else toast(tr('请把光标放在当前连接的表名或别名上'), 'info')
}
function extensions(tab: ScriptTab, engine: Engine, catalog?: Catalog): Extension {
  const tables = catalog?.tables ?? []
  return [
    EditorState.phrases.of(phrases),
    EditorState.tabSize.of(2),
    EditorState.allowMultipleSelections.of(true),
    indentUnit.of('  '),
    history(),
    lineNumbers(),
    foldGutter(),
    highlightSpecialChars(),
    drawSelection(),
    rectangularSelection(),
    crosshairCursor(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    highlightSelectionMatches(),
    search({ top: true }),
    placeholder(tr('输入 SQL，按 Ctrl + Enter 执行当前语句')),
    language(engine, catalog),
    syntaxHighlighting(style),
    theme,
    autocompletion({
      activateOnTyping: true,
      selectOnOpen: true,
      icons: true,
      closeOnBlur: true,
      maxRenderedOptions: 60,
    }),
    keymap.of([
      ...closeBracketsKeymap,
      ...completionKeymap,
      ...searchKeymap,
      ...foldKeymap,
      ...historyKeymap,
      ...defaultKeymap,
      indentWithTab,
    ]),
    linter(
      (view) => {
        const issues: Diagnostic[] = []
        const text = view.state.doc.toString()
        if (text.length > 200000) return []
        for (const st of splitSql(text, engine)) {
          const risk = warning(st, false)
          if (risk && risk.includes('WHERE'))
            issues.push({ from: st.from, to: st.to, severity: 'warning', message: risk })
        }
        return [...issues, ...analyze(text, engine, tables)]
      },
      { delay: 470 },
    ),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) patchTab(tab.id, { sql: u.state.doc.toString(), errorPos: undefined })
      if (u.selectionSet || u.docChanged) {
        const sel = u.state.selection.main,
          ln = u.state.doc.lineAt(sel.head)
        set({ line: ln.number, column: sel.head - ln.from + 1, selection: sel.to - sel.from })
      }
    }),
    hoverTooltip(
      (view, pos) => {
        const m = tableAt(view, pos, tables)
        if (!m) return null
        return {
          pos: m.word.from,
          end: m.word.to,
          above: true,
          create() {
            const dom = document.createElement('div')
            dom.className = 'table-tip'
            dom.textContent =
              m.t.name +
              '  ·  ' +
              m.t.columns.length +
              tr(' 列\n') +
              m.t.columns
                .slice(0, 9)
                .map((c) => c.name + '   ' + c.type + (c.pk ? '   PK' : ''))
                .join('\n') +
              tr('\nCtrl + 单击查看结构')
            return { dom }
          },
        }
      },
      { hoverTime: 500 },
    ),
    EditorView.domEventHandlers({
      mousedown(e, view) {
        if (!e.ctrlKey && !e.metaKey) return false
        const pos = view.posAtCoords(e)
        const match = pos === null ? null : tableAt(view, pos, tables)
        if (!match) return false
        void openTable(tab.profile, match.t.name, 'columns')
        e.preventDefault()
        return true
      },
    }),
    ...(get().prefs.wrap ? [EditorView.lineWrapping] : []),
  ]
}
export default function SqlEditor({ tab }: { tab: ScriptTab }) {
  const el = useRef<HTMLDivElement>(null)
  const engine = useApp((s) => s.profiles.find((p) => p.id === tab.profile)?.engine ?? 'sqlite')
  const cat = useApp((s) => s.catalogs[tab.profile])
  const wrap = useApp((s) => s.prefs.wrap)
  const font = useApp((s) => s.prefs.fontSize)
  const lang = useLanguage()
  // Changes to language, wrapping or schema must not remount CodeMirror,
  // which would reset the user's scroll position in a long SQL script.
  const config = useMemo(() => extensions(tab, engine, cat), [tab.id, tab.profile, engine, cat, wrap, lang])
  const installed = useRef<Extension | null>(null)
  useLayoutEffect(() => {
    const saved = editor.states.get(tab.id)
    installed.current = config
    const state =
      saved && saved.doc.toString() === tab.sql
        ? saved.update({ effects: StateEffect.reconfigure.of(config) }).state
        : EditorState.create({ doc: tab.sql, extensions: config })
    const view = new EditorView({ parent: el.current!, state })
    editor.current = view
    editor.tab = tab.id
    view.contentDOM.setAttribute('aria-label', tr('SQL 编辑器'))
    return () => {
      if (get().tabs.some((t) => t.id === tab.id)) editor.states.set(tab.id, view.state)
      view.destroy()
      editor.current = undefined
      editor.tab = undefined
    }
  }, [tab.id, tab.profile])
  useLayoutEffect(() => {
    const view = editor.current
    if (view && editor.tab === tab.id && installed.current !== config) {
      installed.current = config
      view.dispatch({ effects: StateEffect.reconfigure.of(config) })
      view.contentDOM.setAttribute('aria-label', tr('SQL 编辑器'))
    }
  }, [config, tab.id])
  useEffect(() => {
    const v = editor.current
    if (v && tab.errorPos !== undefined) {
      const pos = Math.min(tab.errorPos, v.state.doc.length),
        line = v.state.doc.lineAt(pos)
      const res = tab.result?.find((r) => r.error)
      v.dispatch(
        setDiagnostics(v.state, [
          { from: pos, to: Math.max(pos, line.to), severity: 'error', message: res?.error || tr('执行错误') },
        ]),
      )
      v.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
    } else if (v && tab.time) v.dispatch(setDiagnostics(v.state, []))
  }, [tab.errorPos, tab.time])
  return (
    <div className="sql-editor" ref={el} style={{ '--editor-size': font + 'px' } as React.CSSProperties} />
  )
}
