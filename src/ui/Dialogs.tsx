import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import {
  CircleHelp,
  Command,
  Copy,
  FileCode2,
  FileText,
  Keyboard,
  Monitor,
  Moon,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Sun,
  Table2,
  type LucideIcon,
} from 'lucide-react'
import { engineNames, engines } from '../shared/model'
import { call, message, native } from './api'
import Parameters from './Parameters'
import { ConnectionDialog } from './ConnectionDialog'
import { SiblingDialog } from './SiblingDialog'
import { menus } from './commands'
import { scriptClick } from './Navigator'
import { Button, cx, Empty, Field, Logo, Modal, Spinner, Toggle } from './primitives'
import {
  copyText,
  defaults,
  dismiss,
  get,
  openModal,
  patchTab,
  prefs,
  report,
  set,
  toast,
  useApp,
} from './state'
import { openTable, resetDemo } from './workbench'
const Builder = lazy(() => import('./Builder'))
const Match = lazy(() => import('./Match'))
const Compare = lazy(() => import('./Compare'))
const Designer = lazy(() => import('./Designer'))
const DataTools = lazy(() => import('./DataTools'))

function ScriptDialog({ id }: { id: string }) {
  const t = get().tabs.find((t) => t.id === id)
  const [name, setName] = useState(t?.title.replace(/\.sql$/i, '') ?? '')
  const [shared, share] = useState(false),
    [busy, wait] = useState(false),
    [error, setError] = useState('')
  if (!t || t.kind !== 'sql') return null
  const save = async () => {
    wait(true)
    try {
      const s = await call('saveScript', { name: name.trim(), sql: t.sql, shared, profileId: t.profile })
      patchTab(id, { title: s.name.replace(/\.sql$/i, '') + '.sql', saved: t.sql, script: s })
      set({ library: await call('library') })
      dismiss()
      toast(shared ? '已保存到共享脚本库' : '已保存到个人脚本库')
    } catch (e) {
      setError(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="保存 SQL 脚本"
      icon={Save}
      width={456}
      footer={
        <>
          <Button onClick={dismiss}>取消</Button>
          <Button tone="primary" busy={busy} disabled={!name.trim()} onClick={save}>
            保存
          </Button>
        </>
      }
    >
      <Field label="脚本名称">
        <input
          value={name}
          maxLength={110}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && name.trim()) void save()
          }}
        />
      </Field>
      <div className="settings-list">
        <Toggle
          label="共享到此工作区"
          checked={shared}
          onChange={share}
          description={
            shared
              ? '其他成员可以阅读和另存 SQL，请勿包含密码或敏感数据。'
              : '保存在个人脚本库，下次可直接打开。'
          }
        />
      </div>
      {error && <p className="inline-error">{error}</p>}
    </Modal>
  )
}
function Settings() {
  const p = useApp((s) => s.prefs),
    mode = get().info?.mode
  return (
    <Modal
      title="偏好设置"
      icon={Settings2}
      width={570}
      footer={
        <>
          <Button
            tone="ghost"
            icon={RotateCcw}
            onClick={() => prefs({ ...defaults, keepHistory: p.keepHistory, restore: p.restore })}
          >
            恢复显示默认值
          </Button>
          <span className="grow" />
          <Button tone="primary" onClick={dismiss}>
            完成
          </Button>
        </>
      }
    >
      <div className="settings-layout">
        <h3>外观与编辑器</h3>
        <div className="theme-picker">
          {(
            [
              ['light', '浅色', Sun],
              ['dark', '深色', Moon],
              ['system', '跟随系统', Monitor],
            ] as const
          ).map(([value, text, Icon]) => (
            <button
              key={value}
              className={cx(value === p.theme && 'active')}
              onClick={() => prefs({ theme: value })}
            >
              <Icon size={16} />
              {text}
            </button>
          ))}
        </div>
        <div className="row paired">
          <Field label="编辑器字号">
            <select value={p.fontSize} onChange={(e) => prefs({ fontSize: +e.target.value })}>
              {[12, 13, 14, 15, 16, 17, 18, 20, 22, 24].map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </select>
          </Field>
          <Field label="界面密度">
            <select
              value={p.density}
              onChange={(e) => prefs({ density: e.target.value as 'compact' | 'standard' })}
            >
              <option value="standard">标准</option>
              <option value="compact">紧凑</option>
            </select>
          </Field>
        </div>
        <Toggle label="编辑器自动换行" checked={p.wrap} onChange={(wrap) => prefs({ wrap })} />
        <Toggle label="关系图显示小地图" checked={p.minimap} onChange={(minimap) => prefs({ minimap })} />
        <h3>查询与数据</h3>
        <div className="row paired">
          <Field label="查询返回上限">
            <select value={p.rowLimit} onChange={(e) => prefs({ rowLimit: +e.target.value })}>
              {[100, 500, 1000, 5000, 10000, 20000, 50000].map((n) => (
                <option key={n} value={n}>
                  {n} 行
                </option>
              ))}
            </select>
          </Field>
          <Field label="默认每页行数">
            <select value={p.pageSize} onChange={(e) => prefs({ pageSize: +e.target.value })}>
              {[25, 50, 100, 200, 500, 1000].map((n) => (
                <option key={n} value={n}>
                  {n} 行
                </option>
              ))}
            </select>
          </Field>
          <Field label="查询超时">
            <select value={p.timeout} onChange={(e) => prefs({ timeout: +e.target.value })}>
              {[10, 30, 60, 120, 300, 600, 1800, 3600].map((n) => (
                <option key={n} value={n}>
                  {n} 秒
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Toggle
          label="记录 SQL 历史"
          checked={p.keepHistory}
          description="最多保留 300 条，可能包含查询中的敏感内容。"
          onChange={(keepHistory) => prefs({ keepHistory })}
        />
        <Toggle
          label="下次恢复 SQL 标签和草稿"
          disabled={mode === 'team'}
          checked={mode !== 'team' && p.restore}
          description={
            mode === 'team' ? '团队模式下禁用本地草稿。' : '草稿保存在本地，不会自动执行外部 SQL。'
          }
          onChange={(restore) => prefs({ restore })}
        />
        <div className="row">
          <Button icon={RotateCcw} onClick={resetDemo}>
            重置示例数据库
          </Button>
          <span className="grow" />
          <span className="muted">设置即时生效</span>
        </div>
      </div>
    </Modal>
  )
}
function Palette() {
  const [q, search] = useState(''),
    [i, choose] = useState(0)
  const el = useRef<HTMLDivElement>(null)
  const items = useMemo(() => {
    const { profiles, catalogs, library } = get()
    const out: { text: string; sub: string; icon: LucideIcon; run: () => unknown }[] = []
    for (const p of profiles) {
      for (const t of catalogs[p.id]?.tables ?? [])
        out.push({
          text: t.name,
          sub: p.name + ' · ' + (t.kind === 'table' ? '表' : '视图'),
          icon: Table2,
          run: () => openTable(p.id, t.name),
        })
    }
    for (const s of library)
      out.push({ text: s.name, sub: '脚本 · ' + s.owner, icon: FileCode2, run: () => scriptClick(s) })
    for (const [group, list] of Object.entries(menus())) {
      for (const cmd of list)
        if (cmd?.run && !cmd.disabled && cmd.text !== '全局搜索')
          out.push({
            text: cmd.text,
            sub: group + (cmd.key ? ' · ' + cmd.key : ''),
            icon: cmd.icon || Command,
            run: cmd.run,
          })
    }
    return out
  }, [])
  const matched = items
    .filter((item) => (item.text + ' ' + item.sub).toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 100)
  useEffect(() => {
    el.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }, [i])
  const select = (idx: number) => {
    if (!matched[idx]) return
    dismiss()
    Promise.resolve(matched[idx].run()).catch(report)
  }
  return (
    <Modal title="全局搜索" icon={Command} width={610} css="palette">
      <div className="input-icon">
        <Search size={18} />
        <input
          autoFocus
          placeholder="搜索表、SQL 脚本或工作台操作…"
          value={q}
          onChange={(e) => {
            search(e.target.value)
            choose(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              choose((i + (e.key === 'ArrowDown' ? 1 : -1) + matched.length) % (matched.length || 1))
            }
            if (e.key === 'Enter') select(i)
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <div className="matches" ref={el}>
        {matched.map(({ icon: Icon, text, sub }, idx) => (
          <button
            key={idx}
            className={cx(i === idx && 'active')}
            onMouseMove={() => choose(idx)}
            onClick={() => select(idx)}
          >
            <Icon size={16} />
            <span className="grow truncate">{text}</span>
            <small>{sub}</small>
          </button>
        ))}
        {!matched.length && (
          <Empty icon={Search} title="没有匹配的内容" description="请检查名称或先连接目标数据库。" />
        )}
      </div>
    </Modal>
  )
}
const keys = [
  ['新建连接', 'Ctrl + N'],
  ['新建查询', 'Ctrl + T'],
  ['打开 SQL 文件', 'Ctrl + O'],
  ['保存到脚本库', 'Ctrl + S'],
  ['关闭标签', 'Ctrl + W'],
  ['恢复关闭的标签', 'Ctrl + Shift + T'],
  ['表格多选 / 连选', '点击行号 / Shift + 点击'],
  ['全选当前页 / 复制', 'Ctrl + A / Ctrl + C'],
  ['粘贴并预览表格区域', 'Ctrl + V'],
  ['撤销 / 重做表格修改', 'Ctrl + Z / Ctrl + Y'],
  ['执行当前语句或选区', 'Ctrl + Enter'],
  ['运行全部 SQL', 'Ctrl + Shift + Enter'],
  ['执行计划', 'Ctrl + Alt + E'],
  ['格式化 SQL', 'Ctrl + Alt + L'],
  ['代码补全', 'Ctrl + Space'],
  ['切换注释', 'Ctrl + /'],
  ['跳转到表结构', 'F12 / Ctrl + 单击'],
  ['查找与替换', 'Ctrl + F'],
  ['搜索工作区', 'Ctrl + K'],
  ['切换侧边栏', 'Ctrl + B'],
  ['刷新当前对象', 'F5'],
  ['偏好设置', 'Ctrl + ,'],
]
function Help({ kind }: { kind: 'about' | 'shortcuts' | 'help' }) {
  if (kind === 'about')
    return (
      <Modal title="关于 DBSail" width={420}>
        <div className="about">
          <Logo size={58} />
          <h2>DBSail · 库帆</h2>
          <span>版本 {get().info?.version}</span>
          <p>支持 {engines.map((e) => engineNames[e]).join('、')} 的数据库工作台。</p>
        </div>
      </Modal>
    )
  if (kind === 'shortcuts')
    return (
      <Modal title="键盘快捷键" icon={Keyboard} width={490}>
        <div className="keys">
          {keys.map(([label, key]) => (
            <div className="row" key={key}>
              <span className="grow">{label}</span>
              <kbd>{key}</kbd>
            </div>
          ))}
        </div>
        {!native && (
          <p className="muted">浏览器可能会优先处理 Ctrl + T、Ctrl + W 等快捷键，可以使用顶部菜单。</p>
        )}
      </Modal>
    )
  return (
    <Modal
      title="使用帮助"
      icon={CircleHelp}
      width={550}
      footer={
        <Button tone="primary" onClick={() => openModal({ kind: 'shortcuts' })}>
          查看快捷键
        </Button>
      }
    >
      <div className="help-copy">
        <h3>连接与查询</h3>
        <p>
          通过左上角的加号添加连接。单击表名查看字段，双击浏览数据。查询窗口用 Ctrl + Enter
          执行当前语句或选区，用 Ctrl + Shift + Enter 运行整段脚本。用 :city
          这类命名参数在执行时填值，也可以在偏好设置中调整结果行数上限。
        </p>
        <p>
          点击已连接的服务器库名，另开一个数据库或架构。点击“解释”查看估算执行计划。结果列有来源信息时，可以右键按主键定位原记录或查看同值记录。
        </p>
        <h3>Redis 与 MongoDB</h3>
        <p>
          这两类连接只开放读取。Redis 可用通配符和类型筛选键，点击键查看剩余有效期和值。MongoDB
          先选择集合或视图，用 JSON
          筛选文档。展开“字段与排序”可指定返回字段和顺序，导出时可选择当前页或全部匹配文档。
        </p>
        <h3>编辑与提交</h3>
        <p>
          双击有主键的表格单元格编辑。按 Enter 暂存，点提交检查
          SQL。手动事务属于整个连接，所有标签共享，执行完成后请提交或回滚。取消查询可能断开连接，已提交的数据不会被撤销。
        </p>
        <p>
          点击行号选择记录，按住 Shift 连选。选中单元格后按 Ctrl + V 粘贴表格区域，核对前后值再暂存。按 Ctrl +
          Z 可以撤销一批未提交的修改。
        </p>
        <h3>表结构与迁移</h3>
        <p>
          右键连接新建表，打开表结构页增加字段或创建索引。可导入
          CSV、JSON、Excel，或在连接间传输数据，可新建目标表。请先用测试环境确认映射关系，再写入正式库。
        </p>
        <p>在表格工具栏发起传输可保留筛选。用“表数据比对”核对有共同主键的表，按需选择新增和更新。</p>
        <h3>备份</h3>
        <p>
          右键 SQLite 或 DuckDB 连接可备份整库。DuckDB
          写连接需先断开。新建同类型连接时可从备份恢复到独立文件。
          {native
            ? '直连 PostgreSQL、MySQL 或 MariaDB 时可选择本机客户端工具进行逻辑备份。'
            : '服务器数据库的原生备份仅支持桌面版。'}
        </p>
        <h3>工作区与共享</h3>
        <p>
          脚本库可保存个人和共享 SQL。共享脚本不会包含连接凭据，请检查 SQL
          正文。桌面、浏览器工作区分别保存连接与草稿。生产环境建议使用数据库提供的只读账户。
        </p>
      </div>
    </Modal>
  )
}
export function Dialogs() {
  const modal = useApp((s) => s.modal)
  if (!modal) return null
  switch (modal.kind) {
    case 'sibling':
      return <SiblingDialog profile={modal.profile} />
    case 'connection':
      return <ConnectionDialog profile={modal.p} engine={modal.engine} />
    case 'parameters':
      return <Parameters modal={modal} />
    case 'script':
      return <ScriptDialog id={modal.tab} />
    case 'settings':
      return <Settings />
    case 'help':
    case 'shortcuts':
    case 'about':
      return <Help kind={modal.kind} />
    case 'palette':
      return <Palette />
    case 'value': {
      let text = String(modal.value ?? 'NULL')
      try {
        if (/^\s*[[{]/.test(text)) text = JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        /* Plain text */
      }
      return (
        <Modal
          title={modal.title}
          icon={FileText}
          width={650}
          footer={
            <Button icon={Copy} onClick={() => copyText(text)}>
              复制
            </Button>
          }
        >
          <pre className="preview">{text}</pre>
        </Modal>
      )
    }
    case 'builder':
      return (
        <Suspense fallback={<Spinner />}>
          <Builder profile={modal.profile} name={modal.table} />
        </Suspense>
      )
    case 'match':
      return (
        <Suspense fallback={<Spinner />}>
          <Match profile={modal.profile} initial={modal.table} />
        </Suspense>
      )
    case 'compare':
      return (
        <Suspense fallback={<Spinner />}>
          <Compare profile={modal.profile} />
        </Suspense>
      )
    case 'designer':
      return (
        <Suspense fallback={<Spinner />}>
          <Designer profile={modal.profile} name={modal.table} />
        </Suspense>
      )
    case 'mongoExport':
    case 'export':
    case 'import':
    case 'backup':
    case 'transfer':
      return (
        <Suspense fallback={<Spinner />}>
          <DataTools modal={modal} />
        </Suspense>
      )
  }
}
