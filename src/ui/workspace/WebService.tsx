import { useEffect, useState } from 'react'
import { ArrowUpRight, Copy, Globe, Link2, Play, Square, Unlink2 } from 'lucide-react'
import { tr } from '../../shared/i18n'
import type { WebCommand, WebStatus } from '../../shared/model'
import { native, message } from '../api'
import { ask, copyText, dismiss, useApp } from '../state'
import { Button, Modal } from '../primitives'
import './workspace.css'

export function WebService() {
  const [status, show] = useState<WebStatus>()
  const [busy, setBusy] = useState<WebCommand>()
  const [error, warn] = useState('')
  const [merged, summary] = useState<WebStatus['merged']>()
  const count = useApp((s) => s.profiles.filter((p) => !p.demo).length)
  useEffect(() => {
    let active = true
    function refresh() {
      native
        ?.web('status')
        .then((s) => {
          if (active) show(s)
        })
        .catch((e) => {
          if (active) warn(message(e))
        })
    }
    refresh()
    const timer = setInterval(refresh, 2500)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [])
  async function run(command: WebCommand) {
    if (!native || busy) return
    if (
      command === 'merge' &&
      !(await ask({
        title: tr('合并独立工作区中的连接？'),
        description: tr(
          '只复制配置，跳过已有连接和无效文件。原记录和数据库文件都会保留，两个模式可能指向同一个文件。',
        ),
        accept: tr('合并连接'),
      }))
    )
      return
    if (
      command === 'stop' &&
      !(await ask({
        title: tr('停止本机浏览器服务？'),
        description: tr('浏览器将断开连接，旧链接随即失效。请提前保存浏览器中的工作。桌面连接不受影响。'),
        accept: tr('停止服务'),
        danger: true,
      }))
    )
      return
    setBusy(command)
    warn('')
    try {
      const next = await native.web(command)
      show(next)
      summary(next.merged)
    } catch (e) {
      warn(message(e))
    } finally {
      setBusy(undefined)
    }
  }
  const running = status?.running
  const locked = !!busy || !!running
  const pending = status && (status.transactions > 0 || status.busy)
  return (
    <Modal
      title={tr('浏览器工作区')}
      icon={Globe}
      width={592}
      footer={
        <>
          <Button onClick={dismiss}>{tr('关闭')}</Button>
          <span className="grow" />
          {running ? (
            <Button tone="danger" icon={Square} onClick={() => run('stop')} disabled={!!busy || pending}>
              {tr('停止服务')}
            </Button>
          ) : (
            <Button icon={Play} onClick={() => run('start')} disabled={!status || !!busy}>
              {tr('启动服务')}
            </Button>
          )}
          <Button
            tone="primary"
            icon={ArrowUpRight}
            onClick={() => run('open')}
            disabled={!status || !!busy}
            busy={busy === 'open'}
          >
            {tr('打开浏览器工作区')}
          </Button>
        </>
      }
    >
      {status && (
        <div className="web-service">
          <div className="web-running">
            <i className={running ? 'dot online' : 'dot'} />
            <strong>{running ? tr('服务运行中') : tr('已停止')}</strong>
            <span className="grow" />
            <span>{tr('仅本机访问')}</span>
          </div>
          {status.origin && (
            <div className="workspace-address">
              <code>{status.origin}</code>
              <Button small icon={Copy} onClick={() => copyText(status.origin!)}>
                {tr('复制地址')}
              </Button>
            </div>
          )}
          <p>
            {running
              ? tr(
                  '浏览器有 {0} 个会话、{1} 个手动事务。地址不含密钥，请通过下方按钮登录。',
                  status.connected,
                  status.transactions,
                )
              : tr('点击打开会自动启动本机服务。退出 DBSail 后服务也会停止。')}
          </p>
          <h3>{tr('连接模式')}</h3>
          <div className="web-choices">
            <button aria-pressed={status.linked} disabled={locked} onClick={() => run('sync')}>
              <Link2 size={17} />
              <b>{tr('同步桌面连接')}</b>
              <span>{tr('共用 {0} 个连接，新增、修改、分组和删除会同步。', count)}</span>
            </button>
            <button aria-pressed={!status.linked} disabled={locked} onClick={() => run('independent')}>
              <Unlink2 size={17} />
              <b>{tr('独立模式')}</b>
              <span>
                {status.legacy < 0
                  ? tr('原连接文件无法读取，文件已保留。')
                  : tr('保留浏览器原有的 {0} 个连接，单独管理。', status.legacy)}
              </span>
            </button>
          </div>
          <p>
            {tr(
              '两端的查询标签、草稿、历史、示例库和事务互不影响。同步模式可使用本机保存的密码，SSH 配置由桌面端管理。',
            )}
          </p>
          {status.linked && status.legacy > 0 && (
            <div>
              <Button small onClick={() => run('merge')} disabled={!!busy}>
                {tr('合并原浏览器连接')}
              </Button>
            </div>
          )}
          {merged && (
            <p role="status">
              {tr(
                '已合并 {0} 个连接，重复 {1} 个，无效或不可用 {2} 个。',
                merged.added,
                merged.duplicates,
                merged.skipped,
              )}
            </p>
          )}
          {running && (
            <p className="web-hint">
              {pending
                ? tr('浏览器中还有事务或任务，请先处理再停止服务。')
                : tr('请先停止服务再切换连接模式。')}
            </p>
          )}
        </div>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
