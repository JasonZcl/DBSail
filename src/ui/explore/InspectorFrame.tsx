import { tr } from '../../shared/i18n'
import { Eye, RefreshCw, Square, Unplug } from 'lucide-react'
import { type ReactNode } from 'react'
import { engineNames, inspectorNames } from '../../shared/model'
import { profileBy, useApp, type InspectorTab } from '../state'
import { SourcePicker } from '../query/QueryPane'
import { cancel, connect, refresh } from '../workbench'
import { Button, Empty } from '../primitives'
import './explore.css'

export function InspectorFrame({ tab, children }: { tab: InspectorTab; children: ReactNode }) {
  const p = profileBy(tab.profile)!
  const cat = useApp((s) => s.catalogs[p.id]),
    pending = useApp((s) => s.jobs[p.id])
  return (
    <div className="table-pane explorer">
      <div className="toolbar table-tools">
        <SourcePicker p={p} />
        <span className="sep" />
        <strong>{inspectorNames[tab.kind]}</strong>
        <span className="read-badge">
          <Eye size={13} />
          {tr('只读')}
        </span>
        <span className="grow" />
        {pending?.tab === tab.id && (
          <Button small tone="ghost" icon={Square} onClick={() => cancel(p.id)}>
            {tr('取消')}
          </Button>
        )}
        <Button
          small
          tone="ghost"
          icon={RefreshCw}
          disabled={!cat || !!pending}
          onClick={() => refresh(p.id)}
        >
          {tr('刷新')}
        </Button>
      </div>
      {!cat ? (
        <Empty icon={Unplug} title={engineNames[p.engine] + tr(' 未连接')}>
          <Button disabled={!!pending} onClick={() => connect(p.id)}>
            {tr('连接数据库')}
          </Button>
        </Empty>
      ) : (
        children
      )}
      {pending?.tab === tab.id && <div className="loading-line" />}
    </div>
  )
}
