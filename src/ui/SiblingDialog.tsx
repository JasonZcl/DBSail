import { tr } from '../shared/i18n'
import { useEffect, useState } from 'react'
import { validRedisDatabase } from '../shared/redis'
import { Database, Plug, RefreshCw } from 'lucide-react'
import { engineNames, environments, hasSchemas, type Output } from '../shared/model'
import { call, message } from './api'
import { dismiss, get, profileBy } from './state'
import { showProfile } from './workbench'
import { Button, EngineIcon, Field, IconButton, Modal, Toggle } from './primitives'

export function SiblingDialog({ profile }: { profile: string }) {
  const p = profileBy(profile)!
  const scoped = hasSchemas(p.engine)
  const oracle = p.engine === 'oracle'
  const redis = p.engine === 'redis'
  const fallback = oracle ? p.user.toUpperCase() : p.engine === 'sqlserver' ? 'dbo' : 'public'
  const [database, db] = useState(p.database)
  const [schema, ns] = useState(scoped ? p.schema : '')
  const [available, list] = useState<Output<'test'>>()
  const [custom, name] = useState<string>()
  const [loading, busy] = useState(true)
  const [saving, submit] = useState(false)
  const [remember, persist] = useState(false)
  const [error, fail] = useState('')
  const [nonce, reload] = useState(0)
  const current = database === p.database && (!scoped || schema === p.schema)
  const label = custom ?? (p.name + ' · ' + database + (scoped && schema ? ' / ' + schema : '')).slice(0, 512)
  const ready = redis
    ? validRedisDatabase(database)
    : !!available?.databases.includes(database) && (!scoped || available.schemas.includes(schema))
  useEffect(() => {
    if (redis) {
      busy(false)
      return
    }
    let live = true
    busy(true)
    fail('')
    const timer = window.setTimeout(() => {
      void call('test', { profile: { ...p, database, schema: '' } })
        .then((res) => {
          if (!live) return
          list(res)
          if (scoped)
            ns((prev) =>
              res.schemas.includes(prev)
                ? prev
                : res.schemas.includes(fallback)
                  ? fallback
                  : (res.schemas[0] ?? ''),
            )
        })
        .catch((e) => {
          if (!live) return
          list((previous) => (previous ? { ...previous, schemas: [] } : undefined))
          fail(message(e))
        })
        .finally(() => {
          if (live) busy(false)
        })
    }, 0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [p, database, scoped, nonce, fallback, redis])
  const save = async () => {
    if (loading || saving || !ready || current || !label.trim()) return
    submit(true)
    fail('')
    try {
      const next = await call('sibling', { id: p.id, name: label.trim(), database, schema, remember })
      await showProfile(next)
    } catch (e) {
      fail(message(e))
    } finally {
      submit(false)
    }
  }
  return (
    <Modal
      title={oracle ? tr('打开其他架构') : tr('打开其他数据库')}
      icon={Database}
      width={510}
      onClose={() => {
        if (!saving) dismiss()
      }}
      footer={
        <>
          <small className="grow">
            {redis
              ? tr('为所选编号新建独立连接。')
              : loading
                ? tr('正在读取可访问的对象…')
                : available
                  ? oracle
                    ? tr('当前服务下有 ') + available.schemas.length + tr(' 个候选架构')
                    : tr('可访问 ') + available.databases.length + tr(' 个数据库')
                  : ''}
          </small>
          <Button disabled={saving} onClick={dismiss}>
            {tr('取消')}
          </Button>
          <Button
            tone="primary"
            icon={Plug}
            disabled={loading || !ready || current || !label.trim()}
            busy={saving}
            onClick={save}
          >
            {tr('添加并连接')}
          </Button>
        </>
      }
    >
      <div className="column exchange-form">
        <div className="backup-origin">
          <EngineIcon engine={p.engine} size={24} />
          <div className="grow">
            <strong>
              {p.name} · {environments[p.env]}
              {p.readOnly ? tr(' · 只读') : ''}
            </strong>
            <small>
              {engineNames[p.engine]} · {p.host}:{p.port} / {p.database}
              {scoped ? ' / ' + p.schema : ''}
            </small>
          </div>
          {!redis && (
            <IconButton
              title={tr('重新读取数据库列表')}
              icon={RefreshCw}
              disabled={loading || saving}
              onClick={() => reload((n) => n + 1)}
            />
          )}
        </div>
        <Field label={oracle ? tr('服务名') : redis ? tr('数据库编号') : tr('目标数据库')}>
          {redis ? (
            <input
              type="number"
              min="0"
              step="1"
              disabled={saving}
              value={database}
              onChange={(e) => {
                db(e.target.value)
                fail('')
                name(undefined)
              }}
            />
          ) : (
            <select
              value={database}
              disabled={loading || saving || oracle}
              onChange={(e) => {
                db(e.target.value)
                fail('')
                name(undefined)
                if (scoped) {
                  ns('')
                  busy(true)
                }
              }}
            >
              {[...new Set([p.database, ...(available?.databases ?? [])])].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          )}
        </Field>
        {scoped && (
          <Field label={tr('目标架构')}>
            <select
              value={schema}
              disabled={loading || saving || !available?.schemas.length}
              onChange={(e) => {
                ns(e.target.value)
                name(undefined)
                fail('')
              }}
            >
              {available?.schemas.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label={tr('新连接名称')}>
          <input value={label} maxLength={512} disabled={saving} onChange={(e) => name(e.target.value)} />
        </Field>
        {get().info?.canSavePassword && (
          <Toggle
            label={tr('为新连接记住数据库密码')}
            description={tr('通过本机系统加密保存。SSH 凭据只在本次会话中使用。')}
            checked={remember}
            onChange={persist}
            disabled={saving}
          />
        )}
        <p className="muted">
          {tr('沿用当前账号、环境、只读状态和连接设置。新连接使用独立会话，原连接的查询标签和事务保持不变。')}
        </p>
        {error ? (
          <p className="inline-error">{error}</p>
        ) : (
          !loading &&
          (!ready || current) && (
            <p className="muted">
              {!ready
                ? tr('未找到可访问的目标，请重新读取数据库列表。')
                : oracle
                  ? tr('请选择其他架构。')
                  : scoped
                    ? tr('请选择不同的数据库或架构。')
                    : tr('请选择其他数据库。')}
            </p>
          )
        )}
      </div>
    </Modal>
  )
}
