import { tr } from '../../shared/i18n'
import { useEffect, useState } from 'react'
import { ArrowRightLeft, Download, HardDriveDownload, Square, Upload } from 'lucide-react'
import type { TaskProgress } from '../../shared/model'
import { call, message } from '../api'
import { profileBy } from '../state'
import { Button, Modal, Spinner } from '../primitives'

const tasks = {
  import: {
    get title() {
      return tr('分批导入数据')
    },
    icon: Upload,
    get unit() {
      return tr('行')
    },
    get note() {
      return tr('按批读取所选文件。提交前停止或写入失败会回滚本次导入。')
    },
  },
  compare: {
    get title() {
      return tr('比对数据')
    },
    icon: ArrowRightLeft,
    get unit() {
      return tr('行')
    },
    get note() {
      return tr('按主键逐批读取两侧数据，只比对同名的普通字段。停止后会清理临时索引。')
    },
  },
  transfer: {
    get title() {
      return tr('传输数据')
    },
    icon: ArrowRightLeft,
    get unit() {
      return tr('行')
    },
    get note() {
      return tr('停止后会撤回本次写入。正在执行的语句完成后才会响应停止请求。')
    },
  },
  export: {
    get title() {
      return tr('导出数据')
    },
    icon: Download,
    get unit() {
      return tr('行')
    },
    get note() {
      return tr('导出会保留筛选条件和排序，停止后会清理临时文件。')
    },
  },
  dump: {
    get title() {
      return tr('备份数据库')
    },
    icon: HardDriveDownload,
    unit: 'MiB',
    get note() {
      return tr('正在通过本机数据库工具创建备份。停止操作会结束该工具并清理临时文件。')
    },
  },
  backup: {
    get title() {
      return tr('备份 SQLite')
    },
    icon: HardDriveDownload,
    get unit() {
      return tr('页')
    },
    get note() {
      return tr('备份完成后将检查文件完整性。请保持当前连接。')
    },
  },
}
export function BulkProgress({
  id,
  kind,
  subtitle,
  onStop,
}: {
  id: string
  kind: TaskProgress['kind']
  subtitle: string
  onStop?: () => void
}) {
  const [task, setTask] = useState<TaskProgress>()
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const duck = kind === 'backup' && profileBy(id)?.engine === 'duckdb'
  const documents =
    kind === 'export' && ['mongodb', 'elasticsearch', 'opensearch'].includes(profileBy(id)?.engine ?? '')
  const { title, icon, unit, note } = documents
    ? { ...tasks.export, title: tr('导出文档'), unit: tr('篇') }
    : duck
      ? {
          title: tr('备份 DuckDB'),
          icon: HardDriveDownload,
          unit: 'MiB',
          note: tr('正在生成独立副本，完成后会以只读方式打开并检查目录。'),
        }
      : tasks[kind]
  useEffect(() => {
    let live = true,
      timer: number
    async function poll() {
      try {
        const current = await call('progress', { id })
        if (live && current?.kind === kind) setTask(current)
      } catch (e) {
        if (live) setError(message(e))
      }
      if (live) timer = window.setTimeout(poll, 260)
    }
    void poll()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [id, kind])
  const cancelling = sent || task?.phase === 'cancelling'
  const finishing = task?.phase === 'finishing'
  const elapsed = task ? Math.max(0, (Date.now() - task.started) / 1000) : 0
  const done = kind === 'dump' ? Math.round(((task?.done ?? 0) * 100) / 1048576) / 100 : (task?.done ?? 0)
  const total = task?.total
  const percent = total ? Math.min(100, Math.floor((100 * done) / total)) : undefined
  const phase = finishing
    ? kind === 'backup'
      ? tr('正在检查备份')
      : kind === 'transfer' || kind === 'import'
        ? tr('正在核对行数')
        : tr('正在完成文件')
    : cancelling
      ? tr('正在停止，等待本次操作结束')
      : kind === 'compare'
        ? tr('正在核对记录')
        : task?.phase === 'writing'
          ? kind === 'transfer' || kind === 'import'
            ? tr('正在写入目标表')
            : tr('正在生成文件')
          : task
            ? kind === 'dump'
              ? tr('等待选择备份工具和保存位置')
              : tr('正在读取数据')
            : tr('正在准备')
  const stop = async () => {
    if (!task) return
    setSent(true)
    onStop?.()
    try {
      await call('cancel', { id, taskId: task.taskId })
    } catch (e) {
      setSent(false)
      setError(message(e))
    }
  }
  return (
    <Modal
      title={title}
      icon={icon}
      width={492}
      onClose={() => {}}
      footer={
        <>
          <small className="grow">
            {tr('已用 ')}
            {Math.floor(elapsed / 60)} {tr('分 ')}
            {Math.floor(elapsed % 60)} {tr('秒')}
            {elapsed > 1 && done > 0
              ? ' · ' + Math.round(done / elapsed).toLocaleString() + ' ' + unit + tr('/秒')
              : ''}
          </small>
          <Button icon={Square} disabled={cancelling || finishing || !task} onClick={stop}>
            {tr('停止')}
            {kind === 'import' ? tr('导入') : title.slice(0, 2)}
          </Button>
        </>
      }
    >
      <div className="column bulk-progress">
        <strong>{subtitle}</strong>
        <div className="row">
          <Spinner />
          <span className="grow">{phase}</span>
          <span>
            {done.toLocaleString()} {total ? ' / ' + total.toLocaleString() : ''} {unit}
          </span>
          {percent !== undefined && <b>{percent}%</b>}
        </div>
        <progress aria-label={title + tr('进度')} value={percent} max={100} />
        <small>{note}</small>
        {error && <p className="inline-error">{error}</p>}
      </div>
    </Modal>
  )
}
