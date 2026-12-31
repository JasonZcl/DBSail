import { changeLanguage, useLanguage } from './appearance'
import { tr, shortcut, language } from '../shared/i18n'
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
import { formatJson } from '../shared/jsonText'
import { engineNames, engines } from '../shared/model'
import { call, message, native } from './api'
import Parameters from './query/Parameters'
import { WebService } from './workspace/WebService'
import { ConnectionManager } from './connections/ConnectionManager'
import { ConnectionDialog } from './connections/ConnectionDialog'
import { TableUsagesDialog } from './catalog/TableUsages'
import { ObjectSearchDialog } from './catalog/ObjectSearch'
import { SessionListDialog } from './connections/SessionList'
import { TargetDialog, VisibilityDialog } from './connections/TargetDialogs'
import { targetProfiles } from './catalog/catalogTree'
import { menus } from './commands'
import { scriptClick } from './catalog/Navigator'
import { Button, cx, Empty, Field, Logo, Modal, Spinner, Toggle } from './primitives'
import {
  copyText,
  catalogBy,
  savedKey,
  defaults,
  dismiss,
  get,
  openModal,
  patchTab,
  prefs,
  report,
  set,
  tabTitle,
  toast,
  useApp,
} from './state'
import { openTable, resetDemo, openDataDirectory } from './workbench'
const Reports = lazy(() => import('./workspace/reports/Reports'))
const TeamCenter = lazy(() => import('./workspace/team/TeamCenter'))
const Builder = lazy(() => import('./query/Builder'))
const Match = lazy(() => import('./data/Match'))
const Compare = lazy(() => import('./schema/Compare'))
const Designer = lazy(() => import('./schema/Designer'))
const CatalogTools = lazy(() => import('./catalog/CatalogTools'))
const DataTools = lazy(() => import('./data/DataTools'))

function ScriptDialog({ id }: { id: string }) {
  const t = get().tabs.find((t) => t.id === id)
  const [name, setName] = useState(t ? tabTitle(t).replace(/\.sql$/i, '') : '')
  const [shared, share] = useState(false),
    [busy, wait] = useState(false),
    [error, setError] = useState('')
  if (!t || t.kind !== 'sql') return null
  const save = async () => {
    wait(true)
    try {
      const s = await call('saveScript', {
        name: name.trim(),
        sql: t.sql,
        shared,
        profileId: savedKey(t.profile),
      })
      patchTab(id, {
        autoTitle: undefined,
        title: s.name.replace(/\.sql$/i, '') + '.sql',
        saved: t.sql,
        script: s,
      })
      set({ library: await call('library') })
      dismiss()
      toast(shared ? tr('已保存到共享脚本库') : tr('已保存到个人脚本库'))
    } catch (e) {
      setError(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title={tr('保存 SQL 脚本')}
      icon={Save}
      width={456}
      footer={
        <>
          <Button onClick={dismiss}>{tr('取消')}</Button>
          <Button tone="primary" busy={busy} disabled={!name.trim()} onClick={save}>
            {tr('保存')}
          </Button>
        </>
      }
    >
      <Field label={tr('脚本名称')}>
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
          label={tr('共享到此工作区')}
          checked={shared}
          onChange={share}
          description={
            shared
              ? tr('其他成员可以阅读和另存 SQL，请勿包含密码或敏感数据。')
              : tr('保存在个人脚本库，下次可直接打开。')
          }
        />
      </div>
      {error && <p className="inline-error">{error}</p>}
    </Modal>
  )
}

function Settings() {
  const lang = useLanguage()
  const p = useApp((s) => s.prefs),
    mode = get().info?.mode
  return (
    <Modal
      title={tr('偏好设置')}
      icon={Settings2}
      width={570}
      footer={
        <>
          <Button
            tone="ghost"
            icon={RotateCcw}
            onClick={() => prefs({ ...defaults, keepHistory: p.keepHistory, restore: p.restore })}
          >
            {tr('恢复显示默认值')}
          </Button>
          <span className="grow" />
          <Button tone="primary" onClick={dismiss}>
            {tr('完成')}
          </Button>
        </>
      }
    >
      <div className="settings-layout">
        <h3>{tr('外观与编辑器')}</h3>
        <div className="language-row">
          <label htmlFor="interface-language">{tr('界面语言')}</label>
          <select
            id="interface-language"
            value={lang}
            onChange={(e) => changeLanguage(e.target.value === 'en' ? 'en' : 'zh-CN')}
          >
            <option lang="zh-CN" value="zh-CN">
              简体中文
            </option>
            <option lang="en" value="en">
              English
            </option>
          </select>
        </div>
        <div className="theme-picker">
          {(
            [
              ['light', tr('浅色'), Sun],
              ['dark', tr('深色'), Moon],
              ['system', tr('跟随系统'), Monitor],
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
          <Field label={tr('编辑器字号')}>
            <select value={p.fontSize} onChange={(e) => prefs({ fontSize: +e.target.value })}>
              {[12, 13, 14, 15, 16, 17, 18, 20, 22, 24].map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </select>
          </Field>
          <Field label={tr('界面密度')}>
            <select
              value={p.density}
              onChange={(e) => prefs({ density: e.target.value as 'compact' | 'standard' })}
            >
              <option value="standard">{tr('标准')}</option>
              <option value="compact">{tr('紧凑')}</option>
            </select>
          </Field>
        </div>
        <Toggle label={tr('编辑器自动换行')} checked={p.wrap} onChange={(wrap) => prefs({ wrap })} />
        <Toggle
          label={tr('关系图显示小地图')}
          checked={p.minimap}
          onChange={(minimap) => prefs({ minimap })}
        />
        <h3>{tr('查询与数据')}</h3>
        <div className="row paired">
          <Field label={tr('查询返回上限')}>
            <select value={p.rowLimit} onChange={(e) => prefs({ rowLimit: +e.target.value })}>
              {[100, 500, 1000, 5000, 10000, 20000, 50000].map((n) => (
                <option key={n} value={n}>
                  {n} {tr('行')}
                </option>
              ))}
            </select>
          </Field>
          <Field label={tr('默认每页行数')}>
            <select value={p.pageSize} onChange={(e) => prefs({ pageSize: +e.target.value })}>
              {[25, 50, 100, 200, 500, 1000].map((n) => (
                <option key={n} value={n}>
                  {n} {tr('行')}
                </option>
              ))}
            </select>
          </Field>
          <Field label={tr('查询超时')}>
            <select value={p.timeout} onChange={(e) => prefs({ timeout: +e.target.value })}>
              {[10, 30, 60, 120, 300, 600, 1800, 3600].map((n) => (
                <option key={n} value={n}>
                  {n} {tr('秒')}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Toggle
          label={tr('记录 SQL 历史')}
          checked={p.keepHistory}
          description={tr('最多保留 300 条，可能包含查询中的敏感内容。')}
          onChange={(keepHistory) => prefs({ keepHistory })}
        />
        <Toggle
          label={tr('下次恢复 SQL 标签和草稿')}
          disabled={mode === 'team'}
          checked={mode !== 'team' && p.restore}
          description={
            mode === 'team' ? tr('团队模式下禁用本地草稿。') : tr('草稿保存在本地，不会自动执行外部 SQL。')
          }
          onChange={(restore) => prefs({ restore })}
        />
        <div className="row">
          <Button icon={RotateCcw} onClick={resetDemo}>
            {tr('重置示例数据库')}
          </Button>
          <span className="grow" />
          <span className="muted">{tr('设置即时生效')}</span>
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
    const { library } = get()
    const profiles = targetProfiles()
    const out: { text: string; sub: string; icon: LucideIcon; run: () => unknown }[] = []
    for (const p of profiles) {
      for (const t of catalogBy(p.id)?.tables ?? [])
        out.push({
          text: t.name,
          sub: p.name + ' · ' + (t.kind === 'table' ? tr('表') : tr('视图')),
          icon: Table2,
          run: () => openTable(p.id, t.name),
        })
    }
    for (const s of library)
      out.push({ text: s.name, sub: tr('脚本 · ') + s.owner, icon: FileCode2, run: () => scriptClick(s) })
    for (const [group, list] of Object.entries(menus())) {
      for (const cmd of list)
        if (cmd?.run && !cmd.disabled && cmd.text !== tr('全局搜索'))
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
    <Modal title={tr('全局搜索')} icon={Command} width={610} css="palette">
      <div className="input-icon">
        <Search size={18} />
        <input
          autoFocus
          placeholder={tr('搜索表、SQL 脚本或工作台操作…')}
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
          <Empty
            icon={Search}
            title={tr('没有匹配的内容')}
            description={tr('请检查名称或先连接目标数据库。')}
          />
        )}
      </div>
    </Modal>
  )
}
const keys = () => [
  [tr('新建连接'), shortcut('Ctrl + N')],
  [tr('新建查询'), shortcut('Ctrl + T')],
  [tr('打开 SQL 文件'), shortcut('Ctrl + O')],
  [tr('保存到脚本库'), shortcut('Ctrl + S')],
  [tr('关闭标签'), shortcut('Ctrl + W')],
  [tr('恢复关闭的标签'), shortcut('Ctrl + Shift + T')],
  [tr('定位与显示列'), shortcut('Ctrl + G')],
  [tr('比较单元格'), shortcut('Ctrl + Shift + D')],
  [tr('克隆行'), shortcut('Ctrl + D')],
  [tr('上一个或下一个匹配'), shortcut('Shift + F3 / F3')],
  [tr('表格多选 / 连选'), tr('点击行号 / Shift + 点击')],
  [tr('扩展单元格选区'), tr('拖动 / Shift + 点击或方向键')],
  [tr('复制聚合结果'), shortcut('Ctrl + Shift + C')],
  [tr('显示 / 隐藏值编辑器'), shortcut('Shift + Enter / Shift + Esc')],
  [tr('全选当前页 / 复制'), shortcut('Ctrl + A / Ctrl + C')],
  [tr('粘贴并预览表格区域'), shortcut('Ctrl + V')],
  [tr('撤销 / 重做表格修改'), shortcut('Ctrl + Z / Ctrl + Y')],
  [tr('执行当前语句或选区'), shortcut('Ctrl + Enter')],
  [tr('运行全部 SQL'), shortcut('Ctrl + Shift + Enter')],
  [tr('执行计划'), shortcut('Ctrl + Alt + E')],
  [tr('格式化 SQL'), shortcut('Ctrl + Alt + L')],
  [tr('代码补全'), shortcut('Ctrl + Space')],
  [tr('切换注释'), shortcut('Ctrl + /')],
  [tr('跳转到表结构'), tr('F12 / Ctrl + 单击')],
  [tr('搜索数据库对象'), shortcut('Ctrl + Shift + O')],
  [tr('查找表引用'), shortcut('Alt + F7')],
  [tr('SQL 查找替换 / 表格页内查找'), shortcut('Ctrl + F')],
  [tr('搜索工作区'), shortcut('Ctrl + K')],
  [tr('切换侧边栏'), shortcut('Ctrl + B')],
  [tr('刷新当前对象'), 'F5'],
  [tr('偏好设置'), shortcut('Ctrl + ,')],
]
function Help({ kind }: { kind: 'about' | 'shortcuts' | 'help' }) {
  if (kind === 'about') {
    const info = get().info!
    const os = info.desktop
    // Only copy the exact lines visible in the dialog, never a state dump.
    const details = [
      'DBSail ' + info.version + ' · ' + info.mode,
      ...(os
        ? [
            os.system + ' ' + os.release + ' · ' + os.arch,
            'Electron ' + os.electron + ' · Node.js ' + os.node,
          ]
        : []),
      language() + ' · ' + get().prefs.theme,
    ].join('\n')
    return (
      <Modal
        title={tr('关于 DBSail')}
        width={480}
        footer={
          <>
            {native && <Button onClick={openDataDirectory}>{tr('打开数据目录')}</Button>}
            <Button icon={Copy} onClick={() => copyText(details, tr('已复制环境信息'))}>
              {tr('复制环境信息')}
            </Button>
          </>
        }
      >
        <div className="about">
          <Logo size={58} />
          <h2>{tr('DBSail · 库帆')}</h2>
          <pre className="support-info">{details}</pre>
          <p>
            {tr('支持 ')}
            {engines.map((e) => engineNames[e]).join(tr('、'))} {tr('的数据库工作台。')}
          </p>
        </div>
      </Modal>
    )
  }
  if (kind === 'shortcuts')
    return (
      <Modal title={tr('键盘快捷键')} icon={Keyboard} width={490}>
        <div className="keys">
          {keys().map(([label, key]) => (
            <div className="row" key={key}>
              <span className="grow">{label}</span>
              <kbd>{key}</kbd>
            </div>
          ))}
        </div>
        {!native && (
          <p className="muted">
            {tr('浏览器可能会优先处理 Ctrl + T、Ctrl + W 等快捷键，可以使用顶部菜单。')}
          </p>
        )}
      </Modal>
    )
  return (
    <Modal
      title={tr('使用帮助')}
      icon={CircleHelp}
      width={550}
      footer={
        <Button tone="primary" onClick={() => openModal({ kind: 'shortcuts' })}>
          {tr('查看快捷键')}
        </Button>
      }
    >
      <div className="help-copy">
        <h3>{tr('连接与查询')}</h3>
        <p>
          {tr(
            '通过左上角的加号添加连接。单击表名查看字段，双击浏览数据。查询窗口用 Ctrl + Enter 执行当前语句或选区，用 Ctrl + Shift + Enter 运行整段脚本。用 :city 这类命名参数在执行时填值，也可以在偏好设置中调整结果行数上限。',
          )}
        </p>
        <p>
          {tr(
            '点击已连接的服务器库名，另开一个数据库或架构。点击“解释”查看估算执行计划。结果列有来源信息时，可以右键按主键定位原记录或查看同值记录。',
          )}
        </p>
        <p>
          {tr(
            '用 Ctrl + Shift + O 按名称查找表、视图和字段。将光标放在表名或别名上，按 F12 打开结构，按 Alt+F7 查找引用。',
          )}
        </p>
        <p>
          {tr(
            '在表格中按 Ctrl + G 查找列，输入 #320 可定位到第 320 列。右键列头可以固定一列。选中单元格按 F12 查看字段定义。',
          )}
        </p>
        <p>
          {tr(
            '表格中按 Ctrl + F 在当前页查找。右键列头按值筛选，或从“表格工具”转置查看。选择两个单元格按 Ctrl + Shift + D 比较，按 Ctrl + D 克隆所选行。克隆后需确认提交才会写入。',
          )}
        </p>
        <h3>{tr('复用与比对查询')}</h3>
        <p>
          {tr(
            '选中一段 SQL，打开“编辑 → 个人 SQL 模板”。用缩写补全，按 Tab 切换占位符。历史面板可筛选失败或耗时较长的查询。',
          )}
        </p>
        <p>
          {tr(
            '在“结果工具”中固定当前结果，重新查询后按同名列比对。分组统计可以按多个字段汇总，双击分组查看明细。仅分析已加载的行，关窗即清除快照。',
          )}
        </p>
        <h3>{tr('整理连接与查找')}</h3>
        <p>
          {tr(
            '在“数据库 → 管理连接”设置分组、置顶或迁移连接配置。左侧筛选按钮可以只看生产库、已连接或置顶的连接。迁移文件含地址和用户名，请妥善保管。',
          )}
        </p>
        <p>
          {tr(
            '用“数据库 → 跨表查找数据”选择查找范围，打开匹配记录查看详情。“导出数据字典”可将结构写成 Excel 或 Markdown。',
          )}
        </p>
        <h3>{tr('索引、图与时序数据')}</h3>
        <p>
          {tr(
            'Elasticsearch 和 OpenSearch 选择索引后可输入关键词或 JSON 查询条件。展开“字段”可限定返回字段和排序。Neo4j 点击标签或关系即可执行只读示例，选择节点可查询相邻节点。QuestDB 使用 8812 端口执行时序 SQL。',
          )}
        </p>
        <h3>{tr('Redis 与 MongoDB')}</h3>
        <p>
          {tr(
            '这两类连接只开放读取。Redis 可用通配符和类型筛选键，点击键查看剩余有效期和值。MongoDB 先选择集合或视图，用 JSON 筛选文档。展开“字段与排序”可指定返回字段和顺序，导出时可选择当前页或全部匹配文档。',
          )}
        </p>
        <h3>{tr('文件导入')}</h3>
        <p>
          {tr(
            '在“数据库 → 从文件导入数据”选择 CSV、TSV 或每行一个对象的 JSONL 文件，先检查行数和列映射。分批导入的文件最多 2 GiB、1,000 万行，需先结束手动事务。Excel 和 JSON 数组上限为 16 MB、2 万行。',
          )}
        </p>
        <h3>{tr('选区与排序')}</h3>
        <p>
          {tr(
            '拖选或按 Shift 加方向键选择单元格，点底部合计查看分列统计。按 Ctrl + Shift + C 复制聚合结果。按 Shift + Enter 查看长文本或整行记录，按 Shift + Esc 收起。',
          )}
        </p>
        <p>
          {tr(
            '按住 Shift 点击其他列头追加排序。用“多列排序”调整优先级。表格回到第一页，查询结果只对已加载行排序。',
          )}
        </p>
        <p>
          {tr(
            '矩形选区只复制和导出框内的可见字段。行号多选按整行导出。分组统计读取已加载的完整查询结果，不受当前页选区限制。',
          )}
        </p>
        <h3>{tr('编辑与提交')}</h3>
        <p>
          {tr(
            '双击有主键的表格单元格编辑。按 Enter 暂存，点提交检查 SQL。手动事务属于整个连接，所有标签共享，执行完成后请提交或回滚。取消查询可能断开连接，已提交的数据不会被撤销。',
          )}
        </p>
        <p>
          {tr(
            '点击行号选择记录，按住 Shift 连选。选中单元格后按 Ctrl + V 粘贴表格区域，核对前后值再暂存。按 Ctrl + Z 可以撤销一批未提交的修改。',
          )}
        </p>
        <h3>{tr('表结构与迁移')}</h3>
        <p>
          {tr(
            '右键连接新建表，打开表结构页增加字段或创建索引。可导入 CSV、TSV、JSON、JSONL、Excel，或在连接间传输数据，可新建目标表。请先用测试环境确认映射关系，再写入正式库。',
          )}
        </p>
        <p>{tr('在表格工具栏发起传输可保留筛选。用“表数据比对”核对有共同主键的表，按需选择新增和更新。')}</p>
        <h3>{tr('备份')}</h3>
        <p>
          {tr(
            '右键 SQLite 或 DuckDB 连接可备份整库。DuckDB 写连接需先断开。新建同类型连接时可从备份恢复到独立文件。',
          )}
          {native
            ? tr('直连 PostgreSQL、MySQL 或 MariaDB 时可选择本机客户端工具进行逻辑备份。')
            : tr('服务器数据库的原生备份仅支持桌面版。')}
        </p>
        <h3>{tr('工作区与共享')}</h3>
        <p>
          {tr(
            '从桌面端打开的本机浏览器默认同步连接。文件菜单可切换独立模式。两端的草稿、历史和事务各自独立。共享脚本前请检查正文，生产环境建议使用只读账户。',
          )}
        </p>
      </div>
    </Modal>
  )
}
const Templates = lazy(() => import('./query/Templates'))
export function Dialogs() {
  const modal = useApp((s) => s.modal)
  if (!modal) return null
  switch (modal.kind) {
    case 'templates':
      return (
        <Suspense fallback={<Spinner />}>
          <Templates id={modal.tab} />
        </Suspense>
      )
    case 'tableUsages':
      return <TableUsagesDialog profile={modal.profile} table={modal.table} />
    case 'objectSearch':
      return <ObjectSearchDialog {...modal} />
    case 'catalogTools':
      return (
        <Suspense fallback={<Spinner />}>
          <CatalogTools data={modal} />
        </Suspense>
      )
    case 'report':
    case 'dashboard':
      return (
        <Suspense fallback={<Spinner />}>
          <Reports key={modal.kind} modal={modal} />
        </Suspense>
      )
    case 'team':
      return (
        <Suspense fallback={<Spinner />}>
          <TeamCenter initial={modal.page} />
        </Suspense>
      )
    case 'webService':
      return <WebService />
    case 'manageConnections':
      return <ConnectionManager selected={modal.profile} />
    case 'sessions':
      return <SessionListDialog profile={modal.profile} />
    case 'visibility':
      return <VisibilityDialog {...modal} />
    case 'sibling':
      return <TargetDialog {...modal} />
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
      const raw = String(modal.value ?? 'NULL')
      const text = /^\s*[[{]/.test(raw) ? formatJson(raw) : raw
      return (
        <Modal
          title={modal.title}
          icon={FileText}
          width={650}
          footer={
            <Button icon={Copy} onClick={() => copyText(raw)}>
              {tr('复制')}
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
    case 'indexExport':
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
