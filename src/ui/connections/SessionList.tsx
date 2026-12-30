import { hasSchemas, isNonSql } from '../../shared/model'
import { KeyRound, Database, SquareTerminal, Unplug } from 'lucide-react'
import { sourceId, targetPath } from '../../shared/connections/connectionScope'
import { tr } from '../../shared/i18n'
import { call } from '../api'
import { Button, Modal, cx } from '../primitives'
import {
  ask,
  dismiss,
  get,
  markDisconnected,
  profileBy,
  report,
  tabWithChanges,
  toast,
  useApp,
  type State,
} from '../state'
import { activate, job, openSql } from '../workbench'

function status(id: string, state: Pick<State, 'catalogs' | 'tx' | 'jobs' | 'tabs'>) {
  if (state.jobs[id]) return state.jobs[id].action
  if (state.tx[id]) return state.catalogs[id]?.needsRollback ? tr('需回滚') : tr('事务中')
  if (state.tabs.some((t) => t.profile === id && t.kind === 'table' && tabWithChanges(t)))
    return tr('表格有待提交的修改')
}
function inspect(id: string) {
  if (isNonSql(profileBy(id)?.engine)) {
    dismiss()
    openSql('', id)
    return
  }
  const tabs = get().tabs.filter((t) => t.profile === id && (t.kind === 'sql' || t.kind === 'table'))
  const tab = tabs.find((t) => t.id === get().active) ?? tabs.find((t) => t.kind === 'sql') ?? tabs[0]
  dismiss()
  if (tab) activate(tab.id)
  else openSql('', id)
}

async function release(id: string) {
  const target = profileBy(id)
  if (!target || sourceId(id) === id || status(id, get())) return
  if (
    !(await ask({
      title: tr('释放查询会话？'),
      description:
        target.name + ' · ' + tr('会话中的临时表和设置会失效。保留 SQL 标签和连接配置，其他库不受影响。'),
      accept: tr('释放会话'),
      danger: true,
    }))
  )
    return
  if (!get().catalogs[id] || status(id, get())) return
  try {
    await job(id, tr('释放会话'), () => call('disconnect', { id }))
    markDisconnected(id)
    if (!get().sourceTrees[sourceId(id)]) dismiss()
    toast(tr('已释放查询会话'))
  } catch (e) {
    report(e)
  }
}

export function SessionListDialog({ profile }: { profile: string }) {
  const catalogs = useApp((s) => s.catalogs)
  const tx = useApp((s) => s.tx)
  const jobs = useApp((s) => s.jobs)
  const tabs = useApp((s) => s.tabs)
  const source = profileBy(profile)
  const ids = Object.keys(catalogs)
    .filter((id) => sourceId(id) === profile)
    .sort(
      (a, b) =>
        Number(!!tx[b]) - Number(!!tx[a]) ||
        catalogs[a].database.localeCompare(catalogs[b].database) ||
        catalogs[a].schema.localeCompare(catalogs[b].schema),
    )
  return (
    <Modal
      icon={KeyRound}
      title={tr('会话与事务')}
      width={556}
      footer={<Button onClick={dismiss}>{tr('关闭')}</Button>}
    >
      <div className="pg-sessions">
        <div className="pg-origin">
          <Database size={16} />
          <strong className="truncate">{source?.name}</strong>
          <span className="grow" />
          <span className="muted">{tr('{0} 个查询会话', String(ids.length))}</span>
        </div>
        <div className="pg-session-list">
          {ids.map((id) => {
            const label = targetPath(profileBy(id)!)
            const pending = status(id, { catalogs, tx, jobs, tabs })
            const blocked = !!pending || id === profile
            return (
              <div className="pg-session" key={id}>
                <div className="pg-session-info">
                  <strong className="truncate" title={label}>
                    {label}
                  </strong>
                  <small className={cx('muted', tx[id] && 'pg-tx-label')}>
                    {tx[id] && <KeyRound size={12} />}
                    {pending ?? tr('已连接')}
                    {id === profile &&
                      ' · ' + (source && hasSchemas(source.engine) ? tr('默认库和架构') : tr('默认数据库'))}
                  </small>
                </div>
                <Button small tone="soft" icon={SquareTerminal} onClick={() => inspect(id)}>
                  {isNonSql(source?.engine) ? tr('打开数据库') : tr('定位查询')}
                </Button>
                <Button
                  small
                  tone="ghost"
                  icon={Unplug}
                  disabled={blocked}
                  title={id === profile ? tr('断开数据源时关闭默认会话') : pending}
                  onClick={() => release(id)}
                >
                  {tr('释放')}
                </Button>
              </div>
            )
          })}
        </div>
        <small className="muted">
          {tr('定位查询可以回到原标签。请先处理手动事务和表格修改，再释放不再使用的会话。')}
        </small>
      </div>
    </Modal>
  )
}
