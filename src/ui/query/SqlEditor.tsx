import { scopeOf } from '../../shared/sql/statements'
import { useLanguage } from '../appearance'
import { tr } from '../../shared/i18n'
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
  startCompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  snippetCompletion,
  snippet,
  type CompletionContext,
  type Completion,
} from '@codemirror/autocomplete'
import { linter, setDiagnostics, type Diagnostic } from '@codemirror/lint'
import { schemaCompletionSource, sql } from '@codemirror/lang-sql'
import { loadBranch, selectedSchemas } from '../catalog/catalogTree'
import { analyze, completionRelation, dialects, sqlReferences, type SqlReference } from './analysis'
import { targetId, sourceId } from '../../shared/connections/connectionScope'
import { tags } from '@lezer/highlight'
import {
  hasSchemas,
  isMysql,
  isNonSql,
  isOceanBase,
  isPg,
  type Catalog,
  type Engine,
  type Table,
} from '../../shared/model'
import { relations, joinCondition } from '../../shared/sql/joins'
import { quote, tableName, limitSelect, splitSql, warning } from '../../shared/sql/statements'
import { editor } from './editorBridge'
import {
  activeTab,
  catalogBy,
  get,
  openModal,
  patchTab,
  profileBy,
  report,
  set,
  toast,
  useApp,
  type ScriptTab,
} from '../state'
import { openTable } from '../workbench'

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
// Resolve explicit targets before looking up the table. A qualified reference
// that cannot be resolved must never fall back to a namesake in this tab.
function referenceTarget(profile: string, ref: SqlReference) {
  const p = profileBy(profile)
  const root = profileBy(sourceId(profile))
  if (!p || !root || isNonSql(p.engine)) return
  const { engine } = p
  const tree = get().sourceTrees[root.id]
  let id = profile
  if (hasSchemas(engine)) {
    if (
      engine === 'duckdb' &&
      ref.catalog &&
      ref.catalog.toLowerCase() !== catalogBy(profile)?.catalog?.toLowerCase()
    )
      return
    const database = engine === 'duckdb' ? p.database : (ref.catalog ?? p.database)
    const schema = ref.schema ?? catalogBy(profile)?.defaultSchema ?? p.schema
    id = targetId(root, database, schema)
    if (id !== profile) {
      if (!tree?.names.includes(database)) return
      const branch = tree.branches.get(database)
      if (branch && !branch.schemas.some((s) => s.name === schema)) return
    }
  } else if (isMysql(engine) || engine === 'clickhouse') {
    const database = ref.schema ?? p.database
    if (database !== p.database && !tree?.names.includes(database)) return
    id = targetId(root, database)
  } else {
    const cat = catalogBy(id)
    if (
      (ref.schema && ref.schema.toLowerCase() !== cat?.schema.toLowerCase()) ||
      (ref.catalog && ref.catalog.toLowerCase() !== cat?.catalog?.toLowerCase())
    )
      return
  }
  return id
}
function resolveReference(profile: string, ref: SqlReference) {
  const id = referenceTarget(profile, ref)
  if (!id) return
  const { engine } = profileBy(id)!
  const catalog = catalogBy(id)
  const tables = catalog?.tables ?? []
  let table = tables.find((t) => t.name === ref.name)
  if (!table && ['sqlite', 'duckdb', 'sqlserver'].includes(engine)) {
    const candidates = tables.filter((t) => t.name.toLowerCase() === ref.name.toLowerCase())
    if (candidates.length === 1) table = candidates[0]
  }
  if (!table && catalog) return
  return { profile: id, table, name: table?.name ?? ref.name }
}
function aliases(source: string, tables: Table[], pos: number, engine: Engine, profile?: string) {
  const map = new Map<string, Table>()
  const used = new Set<string>()
  for (const ref of sqlReferences(source, pos, engine).items) {
    const table = profile
      ? resolveReference(profile, ref)?.table
      : tables.find(
          (t) =>
            t.name === ref.name &&
            (!ref.schema || t.schema === ref.schema) &&
            (!ref.catalog || t.catalog === ref.catalog),
        )
    const name = ref.alias ?? ref.name
    if (used.has(name)) map.delete(name)
    else if (table) map.set(name, table)
    used.add(name)
  }
  return map
}
export function schemaHints(
  text: string,
  before: string,
  tables: Table[],
  engine: Engine,
  pos = before.length,
  profile?: string,
): Completion[] {
  const refs = aliases(text, tables, pos, engine, profile)
  const prefix = /([\w$]+)\.\w*$/.exec(before)
  if (prefix) {
    const part = prefix[1]
    const t =
      refs.get(part) ??
      (isPg(engine)
        ? refs.get(part.toLowerCase())
        : engine === 'oracle' || engine === 'firebird'
          ? refs.get(part.toUpperCase())
          : undefined)
    return t ? columnOptions(t, engine) : []
  }
  if (/\bjoin\s+[\w$]*$/i.test(before)) {
    const opts: Completion[] = []
    const q = (s: string) => tableName(engine, s, scopeOf(tables.find((t) => t.name === s) ?? {}))
    const links = relations(tables)
    for (const origin of new Set(refs.values())) {
      if (!tables.includes(origin)) continue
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
function qualifiedTables(profile: string, ref: SqlReference, word: string): Completion[] {
  const id = referenceTarget(profile, ref)
  const root = profileBy(sourceId(profile))
  if (!id || !root) return []
  const target = profileBy(id)
  if (!target) return []
  const { database, schema, engine } = target
  const tree = get().sourceTrees[root.id]
  const shown = tree?.shown
  if (shown && !shown.has(database)) return []
  const schemas = hasSchemas(engine) && tree ? selectedSchemas(root.id, database) : undefined
  if (schemas && !schemas.has(schema)) return []
  const cached = catalogBy(id)
  const scope = ref.catalog ? ref.catalog + ' / ' + ref.schema : ref.schema!
  if (cached)
    return cached.tables.map((t) => ({
      label: t.name,
      apply: quote(engine, t.name),
      type: 'class',
      boost: 90,
      detail: scope + ' · ' + (t.kind === 'view' ? tr('视图') : tr('表')),
      info: t.comment || undefined,
    }))
  // Only an explicit choice may read a new branch. Typing a qualifier
  // alone never requests metadata or changes the query destination.
  if (!tree) return []
  const label = tr('读取 {0} 的表和视图', scope)
  return [
    {
      label: word || label,
      displayLabel: label,
      type: 'namespace',
      detail: tr('仅读取结构'),
      boost: 95,
      apply(view) {
        const { doc, selection } = view.state
        void loadBranch(root, database, hasSchemas(engine) ? schema : undefined)
          .then(() => {
            if (
              view !== editor.current ||
              !view.hasFocus ||
              view.state.doc !== doc ||
              !selection.eq(view.state.selection)
            )
              return
            const tab = activeTab()
            if (tab?.kind !== 'sql' || tab.profile !== profile) return
            const loaded = catalogBy(id)
            if (!loaded) return
            if (loaded.tables.length) startCompletion(view)
            else toast(hasSchemas(engine) ? tr('当前架构没有表或视图') : tr('此数据库没有表或视图'), 'info')
          })
          .catch(report)
      },
    },
  ]
}

function language(engine: Engine, profile: string, catalog?: Catalog): Extension {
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
            engine === 'oracle' || engine === 'sqlserver' ? tableName(engine, t.name, scopeOf(t)) : undefined,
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
  const local = schemaCompletionSource({ dialect, schema: columns })
  const relationAt = (ctx: CompletionContext, from: number) => {
    if (from === 0 || ctx.state.sliceDoc(from - 1, from) !== '.') return
    return completionRelation(ctx.state.sliceDoc(Math.max(0, from - 5000), from), engine)
  }
  const source = (ctx: CompletionContext) => {
    const word = ctx.matchBefore(/[\w$\u4e00-\u9fff]*/)
    if (!word) return null
    const ref = relationAt(ctx, word.from)
    if (ref) return { from: word.from, options: qualifiedTables(profile, ref, word.text) }
    const before = ctx.state.sliceDoc(Math.max(0, ctx.pos - 4000), ctx.pos)
    if (word.from === word.to && !ctx.explicit && !/(?:\.|JOIN\s+)$/i.test(before)) return null
    const text = ctx.state.sliceDoc(Math.max(0, ctx.pos - 5000), ctx.pos + 2500)
    const options = schemaHints(text, before, tables, engine, Math.min(ctx.pos, 5000), profile)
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
    sql({ dialect, upperCaseKeywords: true }),
    dialect.language.data.of({
      autocomplete: (ctx: CompletionContext) => {
        const word = ctx.matchBefore(/[\w$\u4e00-\u9fff]*/)
        return word && relationAt(ctx, word.from) ? null : local(ctx)
      },
    }),
    dialect.language.data.of({ autocomplete: source }),
  ]
}
function tableAt(v: EditorView, pos: number, profile: string) {
  const p = profileBy(profile)
  if (!p) return
  const { hit } = sqlReferences(v.state.doc.toString(), pos, p.engine)
  if (!hit) return
  const resolved = resolveReference(profile, hit)
  if (resolved)
    return {
      word: { from: hit.from, to: hit.to },
      t: resolved.table,
      profile: resolved.profile,
      name: resolved.name,
    }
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
export function showUsages() {
  const tab = activeTab()
  if (tab?.kind === 'table') return openModal({ kind: 'tableUsages', profile: tab.profile, table: tab.table })
  const view = editor.current
  if (!view || tab?.kind !== 'sql' || editor.tab !== tab.id) return
  const match = tableAt(view, view.state.selection.main.head, tab.profile)
  if (!match) return toast(tr('请把光标放在当前连接的表名或别名上'), 'info')
  openModal({ kind: 'tableUsages', profile: match.profile, table: match.name })
}
export function jumpToTable() {
  const t = activeTab(),
    v = editor.current
  if (!t || !v) return
  const match = tableAt(v, v.state.selection.main.head, t.profile)
  if (match) void openTable(match.profile, match.name, 'columns')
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
    language(engine, tab.profile, catalog),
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
        return [...issues, ...analyze(text, engine, tables, catalog?.defaultSchema)]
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
        const m = tableAt(view, pos, tab.profile)
        if (!m?.t) return null
        const table = m.t
        return {
          pos: m.word.from,
          end: m.word.to,
          above: true,
          create() {
            const dom = document.createElement('div')
            dom.className = 'table-tip'
            dom.textContent =
              tableName(engine, table.name, scopeOf(table)) +
              '  ·  ' +
              table.columns.length +
              tr(' 列\n') +
              table.columns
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
        const match = pos === null ? null : tableAt(view, pos, tab.profile)
        if (!match) return false
        void openTable(match.profile, match.name, 'columns')
        e.preventDefault()
        return true
      },
    }),
    ...(get().prefs.wrap ? [EditorView.lineWrapping] : []),
  ]
}
export default function SqlEditor({ tab }: { tab: ScriptTab }) {
  const el = useRef<HTMLDivElement>(null)
  const engine = useApp((s) => profileBy(tab.profile, s)?.engine ?? 'sqlite')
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
  useLayoutEffect(() => {
    const v = editor.current
    if (!tab.reveal || !v || editor.tab !== tab.id) return
    // Explicitly opening a script hands the keyboard to that script only.
    // Reopening an existing tab must keep its cursor and scroll position.
    if (tab.reveal !== 'focus') {
      const { from, to } = tab.reveal
      if (v.state.doc.toString() === tab.sql && to <= v.state.doc.length)
        v.dispatch({
          selection: { anchor: from, head: to },
          effects: EditorView.scrollIntoView(from, { y: 'center' }),
        })
    }
    const s = get()
    if (s.active === tab.id && !s.modal && !s.prompt && !s.menu && !s.signingOut) v.focus()
    patchTab(tab.id, { reveal: undefined })
  }, [tab.id, tab.reveal])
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
