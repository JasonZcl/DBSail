import { useTargets } from '../catalog/catalogTree'
import { targetLabel } from '../../shared/connections/connectionScope'
import { tr } from '../../shared/i18n'
import { useMemo, useState } from 'react'
import { ArrowRightLeft, Copy, FileCode2, GitCompareArrows, RefreshCw } from 'lucide-react'
import { differences, labels, type Difference } from '../../shared/catalog/compare'
import { isNonSql, engineNames, MAX_SQL } from '../../shared/model'
import { Button, cx, Empty, Field, IconButton, Modal, Spinner } from '../primitives'
import { copyText, dismiss, profileBy, useApp } from '../state'
import { connect, openSql, refresh } from '../workbench'

export default function Compare({ profile }: { profile: string }) {
  const profiles = useTargets().filter((p) => !isNonSql(p.engine)),
    catalogs = useApp((s) => s.catalogs),
    jobs = useApp((s) => s.jobs)
  const [source, from] = useState(profile),
    [target, to] = useState(() => profiles.find((p) => p.id !== profile && catalogs[p.id])?.id ?? '')
  const [q, search] = useState(''),
    [filter, show] = useState('')
  const [checked, tick] = useState(new Set<Difference>())
  const left = catalogs[source],
    right = catalogs[target],
    engine = profileBy(target)?.engine ?? 'sqlite'
  const same = source === target
  const busy = !!jobs[source] || !!jobs[target]
  const list = useMemo(
    () => (left && right && !same ? differences(left, right, engine, profileBy(source)?.engine) : []),
    [left, right, same, engine, source],
  )
  const rows = list.filter(
    (d) =>
      (!filter || d.status === filter) &&
      (d.table + ' ' + d.object).toLowerCase().includes(q.trim().toLowerCase()),
  )
  const visible = rows.slice(0, 400),
    enabled = visible.filter((d) => d.sql)
  const all = enabled.length > 0 && enabled.every((d) => checked.has(d))
  const changes = list.filter((d) => checked.has(d) && d.sql)
  const sql = changes.map((d) => d.sql).join('\n\n')
  const valid = !!sql && sql.length <= MAX_SQL && changes.length <= 300
  function check(items: Difference[], pick: boolean) {
    tick((current) => {
      const next = new Set(current)
      for (const d of items)
        if (pick) next.add(d)
        else next.delete(d)
      return next
    })
  }
  function actions(label: string, id: string, set: (id: string) => void) {
    return (
      <Field label={label}>
        <select
          aria-label={label}
          value={id}
          onChange={(event) => {
            const v = event.target.value
            set(v)
            tick(new Set())
            if (v) void connect(v, false)
          }}
        >
          <option value="">{tr('选择连接')}</option>
          {profiles.map((p) => (
            <option value={p.id} key={p.id}>
              {targetLabel(p)} · {engineNames[p.engine]}
              {catalogs[p.id] ? '' : tr(' · 未连接')}
            </option>
          ))}
        </select>
      </Field>
    )
  }
  function open() {
    dismiss()
    openSql(
      tr('-- 结构补齐草稿。仅含新表与可空列，请先核对字段类型与约束。\n') + sql,
      target,
      tr('结构比对.sql'),
    )
  }
  return (
    <Modal
      title={tr('数据库结构比对')}
      icon={GitCompareArrows}
      width={925}
      footer={
        <>
          <span className="grow muted">
            {sql && !valid
              ? tr('草稿超过 300 条或长度上限，请减少选择')
              : tr('已选 ') + changes.length + tr(' 项 · 仅生成 SQL 草稿')}
          </span>
          <Button icon={Copy} disabled={!valid} onClick={() => copyText(sql)}>
            {tr('复制 SQL')}
          </Button>
          <Button tone="primary" disabled={!valid} icon={FileCode2} onClick={open}>
            {tr('在目标库打开 SQL')}
          </Button>
        </>
      }
    >
      <div className="column diff">
        <div className="diff-pickers">
          {actions(tr('来源连接'), source, from)}
          <IconButton
            icon={ArrowRightLeft}
            title={tr('交换来源和目标')}
            disabled={busy || !source || !target}
            onClick={() => {
              from(target)
              to(source)
              tick(new Set())
            }}
          />
          {actions(tr('目标连接'), target, to)}
          <IconButton
            icon={RefreshCw}
            title={tr('重新读取两侧结构')}
            disabled={!source || !target || same || busy}
            onClick={() => {
              tick(new Set())
              void refresh(source, true)
              void refresh(target, true)
            }}
          />
        </div>
        {busy ? (
          <Spinner text={tr('读取数据库结构…')} />
        ) : !left || !right || same ? (
          <Empty
            icon={GitCompareArrows}
            title={tr('请选择两个不同的连接')}
            description={tr('按对象名称比对当前数据库或架构，连接后即可查看差异。')}
          >
            {!left && source && <Button onClick={() => connect(source, false)}>{tr('连接来源')}</Button>}
            {!right && target && <Button onClick={() => connect(target, false)}>{tr('连接目标')}</Button>}
          </Empty>
        ) : (
          <>
            <div className="row diff-tools">
              <button className={cx(!filter && 'active')} onClick={() => show('')}>
                {tr('全部 ')}
                {list.length}
              </button>
              {Object.entries(labels).map(([k, v]) => (
                <button key={k} className={cx(filter === k && 'active')} onClick={() => show(k)}>
                  {v} {list.filter((d) => d.status === k).length}
                </button>
              ))}
              <span className="grow" />
              <input placeholder={tr('搜索对象或字段')} value={q} onChange={(e) => search(e.target.value)} />
            </div>
            {!!rows.length ? (
              <div className="diff-list">
                <div className="diff-line head">
                  <input
                    type="checkbox"
                    aria-label={tr('选择本页可补齐项')}
                    disabled={!enabled.length}
                    checked={all}
                    onChange={() => check(enabled, !all)}
                  />
                  <span>{tr('对象')}</span>
                  <span>{tr('差异')}</span>
                  <span>{tr('来源定义')}</span>
                  <span>{tr('目标定义')}</span>
                </div>
                {visible.map((d, i) => (
                  <label className="diff-line" key={i}>
                    <input
                      type="checkbox"
                      aria-label={tr('选择 ') + d.table + ' ' + d.object}
                      disabled={!d.sql}
                      checked={checked.has(d)}
                      onChange={(e) => check([d], e.target.checked)}
                    />
                    <span>
                      <strong>{d.table}</strong>
                      {d.object !== d.table && <small>{d.object}</small>}
                    </span>
                    <span className={'status-' + d.status}>{labels[d.status]}</span>
                    <code>{d.source || '—'}</code>
                    <code>{d.target || '—'}</code>
                  </label>
                ))}
              </div>
            ) : (
              <Empty
                title={list.length ? tr('没有符合条件的差异') : tr('当前比对范围内没有差异')}
                icon={GitCompareArrows}
              />
            )}
            {rows.length > visible.length && (
              <small>
                {tr('仅展示前 ')}
                {visible.length} {tr('条，请使用搜索缩小范围。')}
              </small>
            )}
            {sql && (
              <details>
                <summary>{tr('预览补齐 SQL')}</summary>
                <pre className="preview code">{sql}</pre>
              </details>
            )}
            <p className="muted">
              {tr(
                '按名称比较表、视图字段、索引列与外键。仅为目标缺少的基础表和普通列生成草稿，新列默认为可空。请另行核对自增、默认值、索引与约束。不会删除或改写现有字段。',
              )}
            </p>
          </>
        )}
      </div>
    </Modal>
  )
}
