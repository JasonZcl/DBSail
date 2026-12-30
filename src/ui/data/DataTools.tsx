import { objectScope } from '../../shared/sql/statements'
import { targetLabel, sourceId } from '../../shared/connections/connectionScope'
import { useTargets } from '../catalog/catalogTree'
import { tr } from '../../shared/i18n'
import { productionTarget, productionNotice } from '../../shared/connections/production'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowRightLeft,
  Check,
  CircleAlert,
  Download,
  FileSpreadsheet,
  HardDriveDownload,
  Upload,
} from 'lucide-react'
import {
  isNonSql,
  implicitDdl,
  MAX_QUERY,
  MAX_BATCH,
  MAX_TRANSFER,
  type CopyColumn,
  type Cell,
} from '../../shared/model'
import { backupTitle, dumpIssue, dumps, hasNativeDump } from '../../shared/data/backup'
import { copyColumns, copySql, fileColumns } from '../../shared/data/copy'
import { fieldTypes } from '../../shared/catalog/design'
import { isBinary, tableName } from '../../shared/sql/statements'
import { readWorkbook, type ExcelBook } from '../../shared/data/excel'
import { previewFile, type StreamFormat } from '../../shared/data/streamFile'
import { streamImport, type StreamingFile } from './streamImport'
import { parseFile, serialize, type Format } from '../../shared/data/exchange'
import { Button, cx, Field, Modal, Spinner, Toggle } from '../primitives'
import { ask, dismiss, get, patchTab, profileBy, toast, useApp, type Modal as ModalType } from '../state'
import { call, download, message, readFile, saveGenerated, native } from '../api'
import { connect, disconnect, job, openTable, refresh, invalidatePages } from '../workbench'
import { BulkProgress } from './BulkProgress'
import { MetaTable } from '../grid/TablePane'
import { uniqueNames } from '../../shared/sql/results'

type BackupOpts = Extract<ModalType, { kind: 'backup' }>
type DocumentExportOpts = Extract<ModalType, { kind: 'mongoExport' | 'indexExport' }>
type ExportOpts = Extract<ModalType, { kind: 'export' }>
type ImportOpts = Extract<ModalType, { kind: 'import' | 'transfer' }>
const formats: Record<Format, string> = {
  csv: 'CSV',
  tsv: 'TSV',
  json: 'JSON',
  jsonl: 'JSONL',
  sql: 'SQL',
  xlsx: 'Excel',
}
const types: Record<Format, string> = {
  csv: 'text/csv;charset=utf-8',
  json: 'application/json',
  tsv: 'text/tab-separated-values;charset=utf-8',
  jsonl: 'application/x-ndjson;charset=utf-8',
  sql: 'text/plain;charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}
function Backup({ profile }: { profile: string }) {
  const p = profileBy(profile)!
  const spec = hasNativeDump(p.engine) ? dumps[p.engine] : undefined
  const duck = p.engine === 'duckdb'
  const affected = (id: string) => (duck ? sourceId(id) === sourceId(profile) : id === profile)
  const online = useApp((s) => Object.keys(s.catalogs).some(affected))
  const mustDisconnect = duck && online && !p.readOnly
  const tx = useApp((s) => Object.keys(s.tx).some((id) => affected(id) && s.tx[id]))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const hasChanges = useApp((s) =>
    s.tabs.some((t) => affected(t.profile) && t.kind === 'table' && Object.keys(t.edits).length > 0),
  )
  const issue = mustDisconnect && hasChanges ? tr('请先提交或撤销表格中的修改。') : dumpIssue(p)
  async function backup() {
    setBusy(true)
    setError('')
    try {
      if (mustDisconnect) {
        if (Object.keys(get().jobs).some(affected)) throw new Error(tr('当前连接正在执行操作，请稍候'))
        await disconnect(sourceId(profile))
        if (Object.keys(get().catalogs).some(affected)) return
      }
      const file = await job(profile, backupTitle(p.engine), () => call('backup', { id: profile }))
      if (file) {
        dismiss()
        toast(saveGenerated(file) + (file.notice ? ' · ' + file.notice : ''), file.notice ? 'info' : 'ok')
      }
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  if (busy) return <BulkProgress id={profile} kind={spec ? 'dump' : 'backup'} subtitle={targetLabel(p)} />
  return (
    <Modal
      title={backupTitle(p.engine)}
      icon={HardDriveDownload}
      footer={
        <>
          <Button onClick={dismiss}>{tr('取消')}</Button>
          <Button tone="primary" icon={HardDriveDownload} disabled={!!tx || !!issue} onClick={backup}>
            {spec
              ? tr('选择 ') + spec.tool
              : mustDisconnect
                ? tr('断开并备份')
                : native
                  ? tr('选择保存位置')
                  : tr('下载备份')}
          </Button>
        </>
      }
    >
      <div className="column exchange-form">
        <div className="backup-origin">
          <HardDriveDownload size={24} />
          <div>
            <strong>{targetLabel(p)}</strong>
            <small>{spec ? p.host + ':' + p.port + ' / ' + p.database : p.file}</small>
          </div>
        </div>
        {spec ? (
          <>
            <p>
              {p.engine === 'postgres'
                ? tr(
                    '通过 pg_dump 备份当前数据库的所有架构和已提交数据，生成 .dump 文件。还原时请使用 pg_restore。',
                  )
                : tr('通过 ') +
                  spec.tool +
                  tr(' 生成当前库的 .sql 备份，包含表、视图、触发器、例程和事件。非事务表请暂停写入。')}
            </p>
            <p>
              {tr('请从本机可信的安装目录选择 ')}
              <b>{spec.tool}.exe</b>
              {tr('，再选择保存位置。该程序将通过独立连接读取数据库，并通过子进程环境接收登录凭据。')}
            </p>
            <p className="muted">
              {tr(
                '需要与服务器兼容的客户端工具和对象读取权限。备份期间请勿修改表结构。建议先在独立空库中进行还原验证。',
              )}
            </p>
          </>
        ) : duck ? (
          <p>
            {mustDisconnect && tr('将先断开写连接并关闭表标签，临时表不会保留。')}
            {tr(
              '以只读方式复制整个 DuckDB 文件，完成后重新打开副本并检查目录。请在备份期间保持其他写连接关闭。',
            )}
          </p>
        ) : (
          <p>
            {tr(
              '将当前数据库的表、视图、索引、触发器和已提交数据备份到独立的 .db 文件，完成后自动检查完整性。',
            )}
          </p>
        )}
        <p className="muted">
          {tr('备份文件未加密，包含库中全部数据。请保存在可信位置。单个文件最大 2 GiB。')}
        </p>
        {hasChanges && <p className="muted">{tr('表格中尚未提交的编辑不会包含在备份中。')}</p>}
        {(tx || issue || error) && (
          <p className="inline-error">{tx ? tr('请先提交或回滚当前事务。') : issue || error}</p>
        )}
      </div>
    </Modal>
  )
}
function ExportDocuments({ data }: { data: DocumentExportOpts }) {
  const { profile, query, expected } = data
  const objectName = 'index' in query ? query.index : query.collection
  const [name, setName] = useState(objectName.slice(0, 100))
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const over = expected > MAX_TRANSFER
  async function save() {
    if (busy || over || !name.trim()) return
    setBusy(true)
    fail('')
    try {
      const file = await job(profile, tr('导出文档'), () =>
        'index' in query
          ? call('indexExport', { id: profile, ...query, name: name.trim(), expected })
          : call('mongoExport', { id: profile, ...query, name: name.trim(), expected }),
      )
      if (file) {
        dismiss()
        toast(saveGenerated(file, tr('篇')))
      }
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  if (busy) return <BulkProgress id={profile} kind="export" subtitle={name.trim() + '.json'} />
  return (
    <Modal
      title={tr('导出全部匹配文档')}
      icon={Download}
      footer={
        <>
          <small className="grow">
            {expected.toLocaleString()} {tr('篇文档 · ')}
            {data.kind === 'indexExport' ? 'JSON' : tr('扩展 JSON')}
          </small>
          <Button onClick={dismiss}>{tr('取消')}</Button>
          <Button tone="primary" icon={Download} onClick={save} disabled={over || !name.trim()}>
            {tr('开始导出')}
          </Button>
        </>
      }
    >
      <div className="column exchange-form">
        <strong className="truncate">
          {profileBy(profile)?.name} / {objectName}
        </strong>
        <Field label={tr('文件名')} hint={tr('自动添加 .json 后缀。')}>
          <input
            aria-label={tr('文件名')}
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <p className="muted">
          {tr('按当前筛选、字段和排序从头读取，保存为')}
          {data.kind === 'indexExport'
            ? tr('包含 _index、_id 和 _source 的')
            : tr('包含 BSON 类型标记的')}{' '}
          {tr('JSON 数组。文件上限 2 GiB。导出期间请避免修改来源数据。')}
        </p>
        {(error || over) && (
          <p role="alert" className="inline-error">
            {over ? tr('超过 1,000 万篇，请先缩小筛选范围。') : error}
          </p>
        )}
      </div>
    </Modal>
  )
}

function ExportFile({ data }: { data: ExportOpts }) {
  const { name, fields, profile, source, rows, count } = data
  const [format, choose] = useState<Format>('csv')
  const [title, setTitle] = useState(name)
  const [safe, protect] = useState(true),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [all, changeAll] = useState(!!source && (count || 0) > rows.length && (count || 0) <= MAX_TRANSFER)
  const available = fields.map((f) => !isBinary(f.type) && !f.binary)
  const [kept, chooseCols] = useState(available)
  const positions = kept.flatMap((ok, i) => (ok ? [i] : []))
  const selected = positions.map((i) => fields[i])
  const limit = format === 'xlsx' ? MAX_QUERY : MAX_TRANSFER
  const over = !!(source && all && count && count > limit)
  const [streaming, setStreaming] = useState(false)
  const profileItem = profileBy(profile)!
  const n = all ? count : rows.length
  async function save() {
    setBusy(true)
    setError('')
    try {
      if (all && source && count && format !== 'xlsx') {
        setStreaming(true)
        const result = await job(profile, tr('导出数据'), () =>
          call('exportTable', {
            id: profile,
            source,
            columns: selected.map((f) => f.name),
            expected: count,
            format,
            name: title.trim(),
            safe,
          }),
        )
        if (result) {
          dismiss()
          toast(saveGenerated(result))
        }
        return
      }
      let items = rows
      if (all && source) {
        const page = await job(profile, tr('准备导出'), () =>
          call('browse', { id: profile, ...source, offset: 0, size: Math.max(1, count ?? 1) }),
        )
        if (page.count !== count || page.rows.length !== count)
          throw new Error(tr('记录数发生变化，请刷新表格再导出'))
        items = page.rows
      }
      const content = serialize(
        format,
        uniqueNames(selected),
        items.map((row) => positions.map((i) => row[i])),
        profileItem.engine,
        title.trim(),
        safe,
        data.schema,
      )
      download(content, title.trim() + '.' + format, types[format])
      dismiss()
      toast(tr('已生成 ') + items.length + tr(' 行 ') + formats[format] + tr(' 文件'))
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
      setStreaming(false)
    }
  }
  if (streaming) return <BulkProgress id={profile} kind="export" subtitle={title.trim() + '.' + format} />
  return (
    <Modal
      title={tr('导出数据')}
      width={555}
      icon={Download}
      onClose={() => {
        if (!busy) dismiss()
      }}
      footer={
        <>
          <small className="grow">
            {n?.toLocaleString()} {tr('行 · ')}
            {positions.length} {tr('列')}
          </small>
          <Button onClick={dismiss} disabled={busy}>
            {tr('取消')}
          </Button>
          <Button
            tone="primary"
            icon={Download}
            onClick={save}
            busy={busy}
            disabled={!title.trim() || !n || !positions.length || over}
          >
            {tr('导出')}
          </Button>
        </>
      }
    >
      <div className="column exchange-form">
        <div className="segment">
          {(Object.keys(formats) as Format[]).map((k) => (
            <button key={k} className={cx(k === format && 'active')} onClick={() => choose(k)}>
              {formats[k]}
            </button>
          ))}
        </div>
        <Field label={format === 'sql' ? tr('文件名与 INSERT 目标表名') : tr('文件名称')}>
          <div className="row">
            <input autoFocus value={title} className="grow" onChange={(e) => setTitle(e.target.value)} />
            <span className="muted">.{format}</span>
          </div>
        </Field>
        {format === 'sql' && data.schema && title.trim() && (
          <div className="muted truncate" title={tableName(profileItem.engine, title.trim(), data.schema)}>
            {tr('INSERT 目标表')}　<code>{tableName(profileItem.engine, title.trim(), data.schema)}</code>
          </div>
        )}
        {source ? (
          <Field
            label={tr('范围')}
            hint={
              format === 'xlsx'
                ? tr('Excel 最多 50,000 行、150 万个单元格。')
                : tr('全部匹配记录包含当前筛选与排序，最多 1,000 万行、2 GiB。')
            }
          >
            <select value={all ? 'all' : 'page'} onChange={(e) => changeAll(e.target.value === 'all')}>
              <option value="page">
                {tr('当前页 · ')}
                {rows.length} {tr('行')}
              </option>
              <option value="all">
                {tr('全部匹配记录 · ')}
                {count?.toLocaleString()} {tr('行')}
              </option>
            </select>
          </Field>
        ) : (
          <p className="muted">
            {data.selection
              ? tr('仅导出本页选中的 ') + rows.length + tr(' 行记录。')
              : tr('导出结果集中符合筛选条件的所有已加载记录。')}
          </p>
        )}
        {over && (
          <p className="inline-error">
            {format === 'xlsx'
              ? tr('超出 Excel 上限，请改用 CSV、TSV、JSON、JSONL、SQL 或导出当前页。')
              : tr('数据量过大，请先筛选或导出当前页。')}
          </p>
        )}
        <details className="export-columns">
          <summary>
            {tr('导出字段')}{' '}
            <span>
              {positions.length} / {fields.length}
            </span>
          </summary>
          <div className="row">
            <Button small tone="ghost" onClick={() => chooseCols(available)}>
              {tr('全部选择')}
            </Button>
            <Button small tone="ghost" onClick={() => chooseCols(available.map(() => false))}>
              {tr('清空选择')}
            </Button>
          </div>
          <div className="export-checks">
            {fields.map((field, i) => (
              <label key={i} title={field.name + ' · ' + field.type}>
                <input
                  type="checkbox"
                  disabled={!available[i]}
                  checked={kept[i]}
                  onChange={() => chooseCols(kept.map((v, j) => (j === i ? !v : v)))}
                />
                <span>{field.name || 'column_' + (i + 1)}</span>
                {!available[i] && <small>{tr('二进制')}</small>}
              </label>
            ))}
          </div>
        </details>
        {available.includes(false) && (
          <p className="muted">{tr('已排除二进制列，可通过 SQL 转成十六进制文本后导出。')}</p>
        )}
        {(format === 'csv' || format === 'tsv') && (
          <Toggle
            label={tr('防止电子表格将文本识别为公式')}
            checked={safe}
            onChange={protect}
            description={tr('为可能被识别为公式的字符串加单引号。NULL 将导出为空字段。')}
          />
        )}
        {format === 'sql' && (profileItem.engine === 'sqlserver' || profileItem.engine === 'oracle') && (
          <p className="muted">{tr('生成 INSERT 前，请在导出字段中取消选择目标表的自动生成列。')}</p>
        )}
        {(format === 'json' || format === 'jsonl') && (
          <p className="muted">
            {format === 'jsonl' ? tr('每行保存一个 JSON 对象。') : ''}
            {tr('保留 NULL。精确小数和部分大整数按字符串导出。')}
          </p>
        )}
        {error && <p className="inline-error">{error}</p>}
      </div>
    </Modal>
  )
}
export function PickTable({
  title,
  profile,
  table,
  write,
  choose,
  change,
  creating,
}: {
  creating?: boolean
  title: string
  profile: string
  table: string
  write?: boolean
  choose: (id: string) => void
  change: (table: string) => void
}) {
  const profiles = useTargets(),
    cat = useApp((s) => s.catalogs[profile]),
    busy = useApp((s) => s.jobs[profile])
  const tables = cat?.tables.filter((t) => !write || (t.kind === 'table' && t.transactional !== false)) ?? []
  return (
    <div className="picker-row">
      <Field label={tr('{0}连接', title)}>
        <select value={profile} onChange={(e) => choose(e.target.value)}>
          <option value="">{tr('选择连接')}</option>
          {profiles
            .filter((p) => !isNonSql(p.engine) && !(write && p.readOnly))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {targetLabel(p)}
                {!get().catalogs[p.id] ? tr(' · 未连接') : ''}
              </option>
            ))}
        </select>
      </Field>
      <Field label={creating ? tr('新表名') : tr('{0}表', title)}>
        {profile && !cat ? (
          <Button icon={ArrowRight} busy={!!busy} onClick={() => connect(profile, false)}>
            {tr('连接数据库')}
          </Button>
        ) : creating ? (
          <input
            disabled={!cat}
            value={table}
            placeholder={tr('填写新表名称')}
            onChange={(e) => change(e.target.value)}
          />
        ) : (
          <select value={table} disabled={!cat} onChange={(e) => change(e.target.value)}>
            <option value="">{cat && !tables.length ? tr('没有可选表') : tr('选择表')}</option>
            {tables.map((t) => (
              <option key={t.name}>{t.name}</option>
            ))}
          </select>
        )}
      </Field>
    </div>
  )
}
const fileSize = (n: number) =>
  n < 1024
    ? n + ' B'
    : n < 1024 * 1024
      ? (n / 1024).toFixed(1) + ' KiB'
      : (n / 1024 / 1024).toFixed(2) + ' MiB'
function Load({ data }: { data: ImportOpts }) {
  const transfer = data.kind === 'transfer'
  const [source, setSource] = useState(data.profile),
    [from, origin] = useState(data.table ?? '')
  const [profile, setTarget] = useState(transfer ? '' : data.profile),
    [table, dest] = useState(transfer ? '' : (data.table ?? ''))
  const [creating, create] = useState(false),
    [nameOverride, rename] = useState<string>()
  const [draft, define] = useState<CopyColumn[]>([]),
    [skips, skip] = useState<boolean[]>([])
  const catalog = useApp((s) => s.catalogs[profile])
  const engine = profileBy(profile)?.engine ?? 'sqlite'
  const tx = useApp((s) => s.tx[profile])
  const src = useApp((s) => s.catalogs[source]?.tables.find((t) => t.name === from))
  const target = useApp((s) => s.catalogs[profile]?.tables.find((t) => t.name === table))
  const [stream, setStream] = useState<StreamingFile>()
  const [percent, setPercent] = useState(0)
  const controller = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => controller.current?.abort(), [])
  const [book, workbook] = useState<ExcelBook>(),
    [sheet, selectSheet] = useState(0)
  const [filename, fileName] = useState(''),
    [text, setText] = useState(''),
    [emptyNull, empty] = useState(true)
  const [mapping, mapCols] = useState<string[]>([])
  const [error, setError] = useState(''),
    [busy, waiting] = useState(false)
  const [sample, setSample] = useState<Cell[][]>([]),
    [count, tally] = useState(0)
  const [reading, read] = useState(false)
  const previewQueue = useRef(Promise.resolve())
  const [keepView, changeView] = useState(true)
  const initialView = source === data.profile && from === data.table ? data.sourceView : undefined
  const hasFilter = !!(initialView?.search || initialView?.filters.length)
  const view = keepView ? initialView : undefined
  const parsed = useMemo(() => {
    if (transfer) return
    if (stream) {
      const { columns, rows } = stream.preview
      return { columns, rows }
    }
    if (book)
      try {
        return book.read(sheet)
      } catch (e) {
        return message(e)
      }
    if (!text) return
    try {
      return parseFile(text, filename.toLowerCase().endsWith('.json') ? 'json' : 'csv')
    } catch (e) {
      return message(e)
    }
  }, [text, filename, transfer, book, sheet, stream])
  const columns = useMemo(
    () =>
      transfer ? (src?.columns.map((c) => c.name) ?? []) : typeof parsed === 'object' ? parsed.columns : [],
    [src, parsed, transfer],
  )
  // Changing empty-cell semantics must preserve the user's column mappings,
  // renamed fields, types and primary keys.
  const rows = useMemo(() => {
    if (transfer) return sample
    if (typeof parsed !== 'object') return []
    return emptyNull && /\.(csv|tsv)$/i.test(filename)
      ? parsed.rows.map((row) => row.map((v) => (v === '' ? null : v)))
      : parsed.rows
  }, [parsed, transfer, sample, emptyNull, filename])
  const amount = transfer ? count : (stream?.preview.count ?? rows.length)
  const targets = useMemo(
    () => target?.columns.filter((c) => !c.generated && !isBinary(c.type)) ?? [],
    [target],
  )
  useLayoutEffect(() => {
    mapCols(
      columns.map((c, i) =>
        transfer && isBinary(src?.columns[i].type ?? '')
          ? ''
          : (targets.find((t) => t.name.toLowerCase() === c.toLowerCase())?.name ?? ''),
      ),
    )
  }, [columns, targets, src, transfer])
  useEffect(() => {
    if (!transfer) return
    let live = true
    setError('')
    setSample([])
    tally(0)
    read(false)
    if (src) {
      read(true)
      previewQueue.current = previewQueue.current
        .then(async () => {
          if (!live) return
          const res = await job(source, tr('读取预览'), () =>
            call('browse', { search: '', filters: [], ...view, id: source, table: from, size: 5, offset: 0 }),
          )
          if (live) {
            setSample(res.rows)
            tally(res.count)
          }
        })
        .catch((e) => {
          if (live) setError(message(e))
        })
        .finally(() => {
          if (live) read(false)
        })
    }
    return () => {
      live = false
    }
  }, [source, from, src, transfer, view])
  const pick = async () => {
    try {
      const f = await readFile('.csv,.tsv,.json,.jsonl,.ndjson,.xlsx')
      if (!f) return
      read(true)
      fileName(f.name)
      setStream(undefined)
      setPercent(0)
      rename(undefined)
      setText('')
      workbook(undefined)
      selectSheet(0)
      setError('')
      if (/\.(csv|tsv|jsonl|ndjson)$/i.test(f.name)) {
        const format: StreamFormat = /\.tsv$/i.test(f.name) ? 'tsv' : /\.csv$/i.test(f.name) ? 'csv' : 'jsonl'
        if (format === 'csv' && f.size <= 2 * 1024 * 1024) {
          // Keep the small, single-request path (including manual transactions).
          let small
          try {
            small = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())
          } catch {
            throw new Error(tr('文件不是有效的 UTF-8，请转换编码后重试。'))
          }
          if ((small.match(/\r\n|\n|\r/g)?.length ?? 0) < MAX_BATCH) {
            try {
              parseFile(small, 'csv', emptyNull)
              setText(small)
              return
            } catch {
              /* validate via incremental parser */
            }
          }
        }
        const abort = (controller.current = new AbortController())
        const preview = await previewFile(f, format, { signal: abort.signal, progress: setPercent })
        setStream({ file: f, preview })
      } else {
        if (f.size > 16 * 1024 * 1024)
          throw new Error(tr('JSON 数组和 Excel 文件上限为 16 MB，请改用 CSV 或 JSONL。'))
        if (f.name.toLowerCase().endsWith('.xlsx'))
          workbook(readWorkbook(new Uint8Array(await f.arrayBuffer())))
        else setText(await f.text())
      }
    } catch (e) {
      setError(message(e))
    } finally {
      read(false)
    }
  }
  useLayoutEffect(() => {
    if (!creating) return
    define(transfer && src
      ? copyColumns(engine, src.columns, profileBy(source)?.engine)
      : typeof parsed === 'object'
        ? fileColumns(engine, columns, stream ? [stream.preview.typeSample] : parsed.rows)
        : [])
    skip(columns.map((_, i) => !!(transfer && src && isBinary(src.columns[i].type))))
  }, [creating, engine, columns, transfer, src, parsed, source, stream])
  const suggested = transfer ? from : filename.replace(/\.[^.]+$/, '').trim()
  const newName =
    nameOverride ??
    suggested + (suggested && catalog?.tables.some((t) => t.name === suggested) ? '_copy' : '')
  useEffect(() => {
    if (catalog && !catalog.tables.some((t) => t.kind === 'table' && t.transactional !== false)) create(true)
  }, [catalog])
  const destination = creating ? newName.trim() : table
  function updateColumn(i: number, patch: Partial<CopyColumn>) {
    define(draft.map((c, j) => (i === j ? { ...c, ...patch } : c)))
    setError('')
  }
  const definition = creating ? draft.filter((_, i) => !skips[i]) : undefined
  let ddl = '',
    invalid = ''
  if (definition && destination && columns.length) {
    if (catalog?.tables.some((t) => t.name === destination)) invalid = tr('已存在同名对象，请更换名称。')
    else if (tx && (implicitDdl(engine) || engine === 'firebird'))
      invalid = tr('创建新表前请先提交或回滚当前事务。')
    else
      try {
        ddl = copySql(engine, destination, definition, objectScope(profileBy(profile)!, catalog))
      } catch (e) {
        invalid = message(e)
      }
  }
  const createNote =
    creating && engine === 'firebird'
      ? tr('Firebird 会先提交建表，再用独立事务写入。写入失败或取消后，新表仍会保留。')
      : ''
  const pairs = creating
    ? draft.flatMap((c, i) => (skips[i] ? [] : [{ from: columns[i], i, to: c.name }]))
    : mapping.map((to, i) => ({ from: columns[i], i, to })).filter((m) => !!m.to)
  const duplicate = new Set(pairs.map((v) => v.to)).size !== pairs.length
  const required = targets.filter(
    (c) => !c.auto && !c.nullable && c.default === null && !mapping.includes(c.name),
  )
  const pending = get().tabs.some(
    (t) =>
      t.kind === 'table' &&
      t.profile === profile &&
      t.table === destination &&
      Object.keys(t.edits).length > 0,
  )
  const issue =
    invalid ||
    (stream && tx ? tr('分批导入需要独立事务，请先提交或回滚当前事务。') : '') ||
    (typeof parsed === 'string'
      ? parsed
      : amount > (transfer || stream ? MAX_TRANSFER : MAX_BATCH)
        ? transfer
          ? tr('记录数超过单次 1,000 万行上限，请筛选后再传输。')
          : tr('源文件超过 20,000 行，请先拆分。')
        : duplicate
          ? tr('同一目标列只能映射一次。')
          : pending
            ? tr('请先处理目标表的待提交变更。')
            : !creating && amount && required.length
              ? tr('请映射必填字段 ') + required.map((c) => c.name).join('、')
              : transfer && profile === source && from && from === destination
                ? tr('源表与目标表不能相同。')
                : '')
  async function submit() {
    const selected = profileBy(profile)
    if (!selected) return
    const targetName = targetLabel(selected)
    const confirmedTarget = productionTarget(selected, destination)
    if (
      !(await ask({
        title: creating ? tr('创建表并写入数据？') : tr('确认追加数据？'),
        code: ddl || undefined,
        description: creating
          ? tr('在 {0} 新建 {1} 并写入 {2} 行，请核对建表语句。', targetName, destination, amount) +
            (createNote ? ' ' + createNote : '')
          : tr(
              '向 {0} / {1} 追加 {2} 行。不会清空目标表。请确认映射及目标列类型。',
              targetName,
              destination,
              amount,
            ),
        accept: tr('确认写入'),
        danger: selected.env === 'prod',
        production: productionNotice(selected),
      }))
    )
      return
    waiting(true)
    setError('')
    const abort = (controller.current = new AbortController())
    try {
      const written = await job(profile, transfer ? tr('传输数据') : tr('导入数据'), () =>
        transfer
          ? call('transfer', {
              confirmedTarget,
              source,
              table: from,
              target: profile,
              destination,
              create: definition,
              expected: amount,
              mapping: pairs.map(({ from, to }) => ({ from, to })),
              limit: MAX_TRANSFER,
              sourceView: view,
            })
          : stream
            ? streamImport(
                stream,
                {
                  id: profile,
                  confirmedTarget,
                  table: destination,
                  create: definition,
                  columns: pairs.map((v) => v.to),
                  expected: amount,
                },
                pairs.map((v) => v.i),
                emptyNull,
                abort.signal,
              )
            : call('import', {
                confirmedTarget,
                id: profile,
                table: destination,
                create: definition,
                columns: pairs.map((v) => v.to),
                rows: rows.map((r) => pairs.map((v) => r[v.i])),
              }),
      )
      if (creating) await refresh(profile, true)
      invalidatePages(profile, destination)
      const previous = get().tabs.find(
        (t) => t.kind === 'table' && t.profile === profile && t.table === destination,
      )
      if (previous?.kind === 'table')
        patchTab(previous.id, {
          page: undefined,
          error: undefined,
          browse: { ...previous.browse, search: '', filters: [], offset: 0 },
        })
      dismiss()
      await openTable(profile, destination)
      toast(
        (creating ? tr('已创建 ') + destination + tr('，写入 ') : tr('已追加 ')) +
          written +
          tr(' 行') +
          (get().tx[profile] ? tr('，请提交当前事务') : ''),
      )
    } catch (e) {
      setError(message(e))
      if (createNote) await refresh(profile, true).catch(() => {})
    } finally {
      waiting(false)
    }
  }
  if (busy && stream)
    return (
      <BulkProgress
        kind="import"
        id={profile}
        subtitle={filename + ' → ' + destination}
        onStop={() => controller.current?.abort()}
      />
    )
  if (busy && transfer)
    return (
      <BulkProgress
        kind="transfer"
        id={profile}
        subtitle={from + ' → ' + targetLabel(profileBy(profile)!) + ' / ' + destination}
      />
    )
  return (
    <Modal
      title={transfer ? tr('跨库数据传输') : tr('导入数据')}
      icon={transfer ? ArrowRightLeft : Upload}
      width={700}
      onClose={() => {
        if (!busy) dismiss()
      }}
      footer={
        <>
          <span className="grow muted">
            {amount.toLocaleString()} {tr('行 · 已映射 ')}
            {pairs.length} {tr('列')}
          </span>
          <Button onClick={dismiss} disabled={busy}>
            {tr('取消')}
          </Button>
          <Button
            tone="primary"
            icon={Check}
            disabled={
              !catalog || !(creating ? destination : target) || !amount || !pairs.length || !!issue || reading
            }
            busy={busy}
            onClick={submit}
          >
            {transfer ? tr('开始传输') : tr('开始导入')}
          </Button>
        </>
      }
    >
      <div className="column exchange-form">
        {transfer ? (
          <>
            <PickTable
              title={tr('来源')}
              profile={source}
              table={from}
              choose={(id) => {
                setSource(id)
                origin('')
                if (id) void connect(id, false)
              }}
              change={(name) => {
                origin(name)
                rename(undefined)
              }}
            />
            {hasFilter && (
              <Toggle
                label={tr('仅传输符合当前筛选条件的记录')}
                checked={keepView}
                onChange={changeView}
                description={[
                  initialView?.search ? tr('搜索「') + initialView.search + '」' : '',
                  initialView?.filters.length ? initialView.filters.length + tr(' 个字段条件') : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
            )}
          </>
        ) : (
          <>
            <button className="file-input" onClick={pick} disabled={busy || reading}>
              <FileSpreadsheet size={21} />
              <span>
                {filename || tr('选择 CSV、TSV、JSON、JSONL 或 Excel 文件')}
                <small>
                  {stream
                    ? tr('分批导入 · ') +
                      stream.preview.count.toLocaleString() +
                      tr(' 行 · ') +
                      fileSize(stream.file.size)
                    : tr(
                        'UTF-8 CSV / TSV / JSONL 最多 2 GiB、1,000 万行 · JSON 数组和 Excel 最多 16 MB、2 万行',
                      )}
                </small>
              </span>
            </button>
            {book && (
              <Field
                label={tr('Excel 工作表')}
                hint={tr('以首个非空行为表头，跳过空行。公式只读取已保存的计算结果。')}
              >
                <select
                  aria-label={tr('工作表')}
                  value={sheet}
                  onChange={(e) => {
                    selectSheet(Number(e.target.value))
                    setError('')
                  }}
                >
                  {book.names.map((name, i) => (
                    <option value={i} key={i}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {/\.(csv|tsv)$/i.test(filename) && (
              <Toggle
                label={/\.tsv$/i.test(filename) ? tr('TSV 空字段写入 NULL') : tr('CSV 空字段写入 NULL')}
                checked={emptyNull}
                onChange={empty}
              />
            )}
          </>
        )}
        <div className="segment">
          <button
            className={cx(!creating && 'active')}
            onClick={() => {
              create(false)
              setError('')
            }}
          >
            {tr('追加到现有表')}
          </button>
          <button
            className={cx(creating && 'active')}
            onClick={() => {
              create(true)
              setError('')
            }}
          >
            {tr('新建目标表')}
          </button>
        </div>
        <PickTable
          title={tr('目标')}
          write
          profile={profile}
          creating={creating}
          table={creating ? newName : table}
          choose={(id) => {
            setTarget(id)
            dest('')
            setError('')
            if (id) void connect(id, false)
          }}
          change={creating ? rename : dest}
        />
        {creating && catalog && !!draft.length && (
          <>
            <h4>
              {tr('新表字段 ')}
              <small>{tr('取消勾选可跳过字段。类型可修改，请核对精度。')}</small>
            </h4>
            <div className="mapping">
              <div className="copy-row muted">
                <span>{tr('来源字段')}</span>
                <span>{tr('目标名称')}</span>
                <span>{tr('目标类型')}</span>
                <span>{tr('主键')}</span>
                <span>{tr('非空')}</span>
              </div>
              {draft.map((c, i) => {
                const binary = transfer && isBinary(src?.columns[i].type ?? '')
                const types = [...new Set([c.type, ...fieldTypes[engine]])].filter((t) => !isBinary(t))
                return (
                  <div className="copy-row" key={i}>
                    <label className="row" title={binary ? tr('跳过二进制字段') : columns[i]}>
                      <input
                        type="checkbox"
                        disabled={binary}
                        checked={!skips[i]}
                        onChange={() => skip(skips.map((v, j) => (i === j ? !v : v)))}
                      />
                      <span className="truncate">{columns[i]}</span>
                    </label>
                    <input
                      disabled={skips[i]}
                      aria-label={tr('字段名称 ') + columns[i]}
                      value={c.name}
                      onChange={(e) => updateColumn(i, { name: e.target.value })}
                    />
                    <select
                      disabled={skips[i]}
                      aria-label={tr('字段类型 ') + columns[i]}
                      value={c.type}
                      onChange={(e) => updateColumn(i, { type: e.target.value })}
                    >
                      {types.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                    <input
                      disabled={skips[i]}
                      type="checkbox"
                      aria-label={tr('主键 ') + columns[i]}
                      checked={c.primary}
                      onChange={(e) => updateColumn(i, { primary: e.target.checked })}
                    />
                    <input
                      disabled={skips[i] || c.primary}
                      type="checkbox"
                      aria-label={tr('非空 ') + columns[i]}
                      checked={c.primary || c.required}
                      onChange={(e) => updateColumn(i, { required: e.target.checked })}
                    />
                  </div>
                )
              })}
            </div>
            {ddl && (
              <details>
                <summary>{tr('预览建表 SQL')}</summary>
                <pre className="preview code">{ddl}</pre>
              </details>
            )}
          </>
        )}
        {!creating && target && !!columns.length && (
          <>
            <h4>
              {tr('字段映射 ')}
              <small>{tr('选择跳过的字段将使用目标表默认值')}</small>
            </h4>
            <div className="mapping">
              {columns.map((name, i) => (
                <div key={i} className="mapping-row">
                  <span className="truncate" title={name}>
                    {name}
                  </span>
                  <ArrowRight size={14} />
                  <select
                    value={mapping[i] ?? ''}
                    aria-label={tr('目标列 ') + name}
                    disabled={transfer && isBinary(src?.columns[i].type ?? '')}
                    onChange={(e) => mapCols(mapping.map((v, j) => (i === j ? e.target.value : v)))}
                  >
                    <option value="">{tr('跳过')}</option>
                    {targets.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name} · {c.type}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </>
        )}
        {reading ? (
          <Spinner text={transfer ? tr('读取预览…') : tr('正在检查文件 · ') + percent + '%'} />
        ) : (
          !!rows.length && (
            <>
              <h4>
                {tr('源数据预览 ')}
                <small>
                  {tr('前 ')}
                  {Math.min(5, rows.length)} {tr('行')}
                </small>
              </h4>
              <div className="import-sample">
                <MetaTable
                  headers={columns}
                  rows={rows
                    .slice(0, 5)
                    .map((r) => r.map((v) => (v === null ? 'NULL' : String(v).slice(0, 95))))}
                />
              </div>
            </>
          )
        )}
        <p className="muted">
          {creating
            ? tr('新表仅按当前字段、主键和非空约束创建。自增、默认值、索引、外键及触发器不会复制。')
            : tr('向现有表追加记录，保留原数据。仅支持事务表。')}
          {createNote && ' ' + createNote}
        </p>
        {(error || issue) && (
          <p className="inline-error">
            <CircleAlert size={15} />
            {error || issue}
          </p>
        )}
      </div>
    </Modal>
  )
}
export default function DataTools({
  modal,
}: {
  modal: ExportOpts | ImportOpts | BackupOpts | DocumentExportOpts
}) {
  if (modal.kind === 'mongoExport' || modal.kind === 'indexExport') return <ExportDocuments data={modal} />
  if (modal.kind === 'backup') return <Backup profile={modal.profile} />
  return modal.kind === 'export' ? <ExportFile data={modal} /> : <Load data={modal} />
}
