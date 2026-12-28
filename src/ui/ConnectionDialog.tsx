import { useRef, useState } from 'react'
import {
  Check,
  CheckCircle,
  CircleAlert,
  Database,
  Eye,
  EyeOff,
  FilePlus,
  FolderOpen,
  HardDriveUpload,
  PlugZap,
  ShieldCheck,
} from 'lucide-react'
import {
  blankProfile,
  engineNames,
  environments,
  engines,
  isFileEngine,
  isMysql,
  isPg,
  ports,
  queryOnly,
  type Engine,
  type Profile,
  type Credentials,
  type TunnelOptions,
  type Output,
} from '../shared/model'
import { call, message, native, readFile, uploadBackup } from './api'
import { Button, cx, EngineIcon, Field, IconButton, Modal, Toggle } from './primitives'
import { dismiss, get } from './state'
import { saveProfile, showProfile } from './workbench'

export function ConnectionDialog({ profile, engine }: { profile?: Profile; engine?: Engine }) {
  const info = get().info!
  const [p, change] = useState<Profile>(profile ?? blankProfile(engine ?? 'mysql'))
  const [sshSecret, sshPass] = useState<string>()
  const [password, pass] = useState<string | undefined>()
  const [remember, memory] = useState(!!profile?.remembered && info.canSavePassword)
  const [peek, setPeek] = useState(false),
    [creating, create] = useState(!profile && isFileEngine(p.engine) && !native)
  const [recover, restore] = useState(false)
  const [source, setSource] = useState<File | string>()
  const [upload, setUpload] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const [advanced, advancedSet] = useState(false),
    [busy, setBusy] = useState<'test' | 'save'>()
  const [test, setTest] = useState<Output<'test'>>()
  const [error, setError] = useState('')
  const sqlite = p.engine === 'sqlite',
    local = isFileEngine(p.engine),
    pg = isPg(p.engine),
    clickhouse = p.engine === 'clickhouse'
  const edit = !!profile?.id
  const patch = (part: Partial<Profile>) => {
    change((prev) => ({ ...prev, ...part }))
    setError('')
    if (
      Object.keys(part).some((k) =>
        [
          'host',
          'port',
          'user',
          'file',
          'tls',
          'ca',
          'serverKey',
          'ssh',
          'database',
          'schema',
          'readOnly',
        ].includes(k),
      )
    )
      setTest(undefined)
  }
  const ssh = p.ssh
  const sshPatch = (part: Partial<TunnelOptions>) => {
    if (!ssh) return
    if (part.auth || part.keyFile) sshPass(undefined)
    patch({ ssh: { ...ssh, ...part } })
  }
  function engineChange(engine: Engine) {
    if (edit || engine === p.engine) return
    change({ ...blankProfile(engine), name: p.name })
    pass(undefined)
    sshPass(undefined)
    setTest(undefined)
    setError('')
    create(isFileEngine(engine) && !native)
    restore(false)
    setSource(undefined)
    advancedSet(false)
  }
  async function chooseBackup() {
    const f = native
      ? await native.action(sqlite ? 'choose-file' : 'choose-duckdb')
      : await readFile(sqlite ? '.db,.db3,.sqlite,.sqlite3' : '.duckdb,.ddb')
    if (!f) return
    if (typeof f !== 'string' && (f.size < 512 || f.size > 2 * 1024 * 1024 * 1024)) {
      setError('请选择有效的 ' + engineNames[p.engine] + ' 备份文件，最大 2 GiB。')
      return
    }
    setSource(f)
    const base = (typeof f === 'string' ? f : f.name)
      .split(/[\\/]/)
      .pop()!
      .replace(/\.[^.]+$/, '')
    patch({
      file: native ? '' : base + (sqlite ? '_restored.db' : '_restored.duckdb'),
      name: p.name || base + ' 恢复副本',
    })
  }
  const run = async (action: 'test' | 'save') => {
    if (busy) return
    setError('')
    setBusy(action)
    const data: Credentials = {
      profile: p,
      password,
      sshSecret: ssh ? sshSecret : undefined,
      remember,
      create: local && creating,
    }
    try {
      if (recover && local) {
        if (!source || !p.file.trim()) throw new Error('请选择备份文件和恢复位置')
        const abort = new AbortController()
        controller.current = abort
        setUpload(0)
        const profile =
          typeof source === 'string'
            ? await call('restore', { profile: p, source })
            : await uploadBackup(p, source, setUpload, abort.signal)
        await showProfile(profile)
      } else if (action === 'test') {
        const res = await call('test', data)
        setTest(res)
      } else {
        if (local ? !creating : p.database.trim() || pg || clickhouse) await call('test', data)
        await saveProfile(data)
      }
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <Modal
      title={edit ? '编辑连接' : '新建连接'}
      icon={Database}
      width={622}
      onClose={() => {
        if (!busy) dismiss()
      }}
      css="connect-dialog"
      footer={
        <>
          {!recover && (
            <Button
              icon={PlugZap}
              busy={busy === 'test'}
              disabled={!!busy || (local && creating)}
              onClick={() => run('test')}
            >
              测试连接
            </Button>
          )}
          {busy && recover && (
            <small>
              {native || upload === 100 ? '正在检查并恢复备份…' : '正在上传备份 · ' + upload + '%'}
            </small>
          )}
          <span className="grow" />
          <Button
            disabled={!!busy && (!recover || !!native || upload === 100)}
            onClick={() => (busy ? controller.current?.abort() : dismiss())}
          >
            {busy && recover && !native && upload < 100 ? '取消上传' : '取消'}
          </Button>
          <Button tone="primary" busy={busy === 'save'} disabled={!!busy} onClick={() => run('save')}>
            {recover ? '恢复并连接' : creating && local ? '创建并连接' : '保存并连接'}
          </Button>
        </>
      }
    >
      <fieldset disabled={!!busy} style={{ minWidth: 0, padding: 0, border: 0, margin: 0 }}>
        <div className="engine-list">
          {engines.map((engine) => (
            <button
              key={engine}
              aria-pressed={p.engine === engine}
              aria-label={engineNames[engine]}
              disabled={edit && engine !== p.engine}
              className={cx(p.engine === engine && 'active')}
              onClick={() => engineChange(engine)}
            >
              <EngineIcon size={19} engine={engine} />
              {engineNames[engine]}
              {p.engine === engine && <Check size={13} />}
            </button>
          ))}
        </div>
        <div className="form-grid">
          <Field label="连接名称" className="span3">
            <input
              value={p.name}
              autoFocus
              onChange={(e) => patch({ name: e.target.value })}
              placeholder={local ? '例如 本地项目' : '例如 开发环境 · 订单服务'}
            />
          </Field>
          <Field label="环境">
            <select
              value={p.env}
              onChange={(e) =>
                patch({
                  env: e.target.value as Profile['env'],
                  readOnly: e.target.value === 'prod' || p.readOnly,
                })
              }
            >
              {Object.entries(environments).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          {local ? (
            <div className="full column">
              {!edit && (
                <div className="segment">
                  <button
                    onClick={() => {
                      create(false)
                      restore(false)
                      patch({ file: '', schema: 'main' })
                    }}
                    className={cx(!creating && 'active')}
                  >
                    打开已有文件
                  </button>
                  <button
                    onClick={() => {
                      create(true)
                      restore(false)
                      patch({ file: '', schema: 'main', readOnly: false })
                    }}
                    className={cx(creating && !recover && 'active')}
                  >
                    新建数据库
                  </button>
                  <button
                    className={cx(recover && 'active')}
                    onClick={() => {
                      create(true)
                      restore(true)
                      setSource(undefined)
                      patch({ file: '', schema: 'main', readOnly: false })
                    }}
                  >
                    从备份恢复
                  </button>
                </div>
              )}
              {recover && (
                <button className="file-input" onClick={chooseBackup}>
                  <HardDriveUpload size={20} />
                  <span>
                    {source
                      ? typeof source === 'string'
                        ? source
                        : source.name
                      : '选择 ' + engineNames[p.engine] + ' 备份文件'}
                    <small>
                      {sqlite
                        ? '只读取备份，校验后生成独立新库。支持未加密的 SQLite 文件，最大 2 GiB。'
                        : '请选已正常关闭的可信 DuckDB 文件，最大 2 GiB。校验后会创建独立副本。'}
                    </small>
                  </span>
                </button>
              )}
              <Field
                label={recover ? '恢复到新文件' : native ? engineNames[p.engine] + ' 文件' : '工作区文件名'}
                hint={
                  !native
                    ? recover
                      ? '备份会上传到当前账号的工作区。同名数据库不会被覆盖。'
                      : sqlite
                        ? '浏览器版使用服务端独立工作区中的 .db 或 .sqlite 文件。'
                        : '浏览器版使用服务端独立工作区中的 .duckdb 或 .ddb 文件。'
                    : creating
                      ? '创建新文件，不会覆盖现有数据库。'
                      : ''
                }
              >
                <div className="row">
                  <input
                    className="grow"
                    value={p.file}
                    onChange={(e) => patch({ file: e.target.value })}
                    placeholder={
                      native
                        ? creating
                          ? '选择新文件位置'
                          : '选择本机数据库文件'
                        : sqlite
                          ? 'project.db'
                          : 'project.duckdb'
                    }
                  />
                  {native && (
                    <Button
                      icon={creating ? FilePlus : FolderOpen}
                      onClick={async () => {
                        const file = await native?.action(
                          sqlite
                            ? creating
                              ? 'create-file'
                              : 'choose-file'
                            : creating
                              ? 'create-duckdb'
                              : 'choose-duckdb',
                        )
                        if (file) patch({ file })
                      }}
                    >
                      {creating ? '选择保存位置' : '浏览文件'}
                    </Button>
                  )}
                </div>
              </Field>
              {!sqlite && !creating && (
                <Field label="架构" hint="默认为 main。测试连接后可选择已有架构。">
                  <input
                    list="schemas"
                    value={p.schema}
                    placeholder="main"
                    onChange={(e) => patch({ schema: e.target.value })}
                  />
                  <datalist id="schemas">
                    {test?.schemas.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </Field>
              )}
            </div>
          ) : (
            <>
              <Field label="主机" className="span3">
                <input
                  value={p.host}
                  onChange={(e) => patch({ host: e.target.value })}
                  placeholder="127.0.0.1"
                />
              </Field>
              <Field label="端口">
                <input
                  type="number"
                  min="1"
                  max="65535"
                  value={p.port || ''}
                  onChange={(e) => patch({ port: Number(e.target.value) })}
                />
              </Field>
              <Field label="用户名" className="span2">
                <input autoComplete="off" value={p.user} onChange={(e) => patch({ user: e.target.value })} />
              </Field>
              <Field label="密码" className="span2">
                <div className="password-wrap">
                  <input
                    type={peek ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password ?? ''}
                    placeholder={profile?.hasPassword ? '保留已有密码' : '输入密码'}
                    onChange={(e) => {
                      pass(e.target.value)
                      setTest(undefined)
                    }}
                  />
                  <IconButton
                    small
                    title={peek ? '隐藏密码' : '显示密码'}
                    type="button"
                    icon={peek ? EyeOff : Eye}
                    onClick={() => setPeek(!peek)}
                  />
                </div>
              </Field>
              <Field
                label="数据库"
                className={pg ? 'span2' : 'full'}
                hint={
                  pg
                    ? '切换数据库后重新测试可更新架构列表。'
                    : clickhouse
                      ? '请使用 HTTP 端口（通常为 8123）或 HTTPS 端口（通常为 8443）。'
                      : '测试连接后可从下拉列表选择数据库。'
                }
              >
                <input
                  list="databases"
                  value={p.database}
                  onChange={(e) => patch({ database: e.target.value })}
                  placeholder={blankProfile(p.engine).database || '输入数据库名'}
                />
                <datalist id="databases">
                  {test?.databases.map((d) => (
                    <option key={d} value={d} />
                  ))}
                </datalist>
              </Field>
              {pg && (
                <Field label="架构" className="span2">
                  <input
                    list="schemas"
                    value={p.schema}
                    onChange={(e) => patch({ schema: e.target.value })}
                    placeholder="public"
                  />
                  <datalist id="schemas">
                    {test?.schemas.map((n) => (
                      <option key={n} value={n} />
                    ))}
                  </datalist>
                </Field>
              )}
            </>
          )}
        </div>
        <div className="settings-list">
          <Toggle
            label="只读连接"
            checked={p.readOnly}
            disabled={(local && creating) || queryOnly(p.engine)}
            onChange={(v) => patch({ readOnly: v })}
            description={
              clickhouse
                ? '支持查询、浏览、导出和作为传输来源。'
                : p.engine === 'duckdb'
                  ? '同一文件有写连接时不能另开连接。多个只读连接可共享文件。'
                  : p.engine === 'tidb' && p.readOnly
                    ? '工作台限制写入。请同时使用仅有查询权限的 TiDB 账号。'
                    : p.env === 'prod'
                      ? '建议使用仅有查询权限的生产账号。'
                      : undefined
            }
          />
          {!local && (
            <>
              <Toggle
                label="记住密码"
                checked={remember}
                disabled={!info.canSavePassword}
                onChange={memory}
                description={
                  !info.canSavePassword ? '此工作区仅临时保留会话凭据。' : '使用本机系统加密存储。'
                }
              />
              <Toggle
                label="使用 TLS 加密连接"
                checked={p.tls}
                onChange={(v) => {
                  const port =
                    clickhouse && p.port === (v ? ports.clickhouse : 8443)
                      ? v
                        ? 8443
                        : ports.clickhouse
                      : p.port
                  patch({ tls: v, port })
                  if (v) advancedSet(true)
                }}
              />
              {native && (
                <Toggle
                  label="通过 SSH 隧道连接"
                  checked={!!ssh}
                  onChange={(enabled) => {
                    sshPass(undefined)
                    patch({
                      ssh: enabled
                        ? { host: '', port: 22, user: '', auth: 'key', fingerprint: '' }
                        : undefined,
                    })
                    if (enabled)
                      requestAnimationFrame(() =>
                        document.querySelector('.ssh-options')?.scrollIntoView({ block: 'nearest' }),
                      )
                  }}
                  description={
                    ssh ? '上方数据库地址需填写跳板机可访问的地址。SSH 凭据仅本次会话有效。' : undefined
                  }
                />
              )}
              {ssh && native && (
                <div className="form-grid ssh-options">
                  <Field label="SSH 主机" className="span3">
                    <input
                      autoComplete="off"
                      value={ssh.host}
                      placeholder="jump.example.com"
                      onChange={(e) => sshPatch({ host: e.target.value })}
                    />
                  </Field>
                  <Field label="SSH 端口">
                    <input
                      type="number"
                      min="1"
                      max="65535"
                      value={ssh.port || ''}
                      onChange={(e) => sshPatch({ port: Number(e.target.value) })}
                    />
                  </Field>
                  <Field label="SSH 用户名" className="span2">
                    <input
                      autoComplete="off"
                      value={ssh.user}
                      onChange={(e) => sshPatch({ user: e.target.value })}
                    />
                  </Field>
                  <Field label="SSH 认证方式" className="span2">
                    <select
                      aria-label="SSH 认证方式"
                      value={ssh.auth}
                      onChange={(e) =>
                        sshPatch({ auth: e.target.value as TunnelOptions['auth'], keyFile: undefined })
                      }
                    >
                      <option value="key">私钥文件</option>
                      <option value="agent">SSH Agent</option>
                      <option value="password">密码</option>
                    </select>
                  </Field>
                  {ssh.auth === 'key' && (
                    <Field label="私钥路径" className="full">
                      <div className="row">
                        <input
                          className="grow"
                          value={ssh.keyFile ?? ''}
                          placeholder="请选择本机私钥"
                          readOnly
                        />
                        <Button
                          icon={FolderOpen}
                          onClick={async () => {
                            const path = await native?.action('choose-key')
                            if (path) sshPatch({ keyFile: path })
                          }}
                        >
                          选择私钥
                        </Button>
                      </div>
                    </Field>
                  )}
                  {ssh.auth !== 'agent' && (
                    <Field label={ssh.auth === 'key' ? '私钥口令' : 'SSH 密码'} className="full">
                      <input
                        autoComplete="new-password"
                        type="password"
                        placeholder={ssh.auth === 'key' ? '未加密私钥可留空' : '仅在本次会话中使用'}
                        value={sshSecret ?? ''}
                        onChange={(e) => {
                          sshPass(e.target.value)
                          setTest(undefined)
                          setError('')
                        }}
                      />
                    </Field>
                  )}
                  {ssh.auth === 'agent' && (
                    <small className="full muted">使用已在系统 SSH Agent 加载的密钥进行认证。</small>
                  )}
                  <Field
                    label="SSH 主机指纹"
                    className="full"
                    hint="请向管理员获取并独立核对主机的 SHA256 指纹。指纹不符会终止连接。"
                  >
                    <input
                      aria-label="SSH 主机指纹"
                      value={ssh.fingerprint}
                      autoComplete="off"
                      placeholder="SHA256:…"
                      onChange={(e) => sshPatch({ fingerprint: e.target.value })}
                    />
                  </Field>
                </div>
              )}
              <button className="link advanced-link" onClick={() => advancedSet(!advanced)}>
                <ShieldCheck size={14} />
                {advanced ? '收起' : '配置'}证书{isMysql(p.engine) ? '与公钥' : ''}
              </button>
              {advanced && (
                <div className="column">
                  {p.tls && (
                    <Field label="CA 证书 · PEM" hint="留空使用系统信任的证书。">
                      <textarea
                        value={p.ca}
                        placeholder="-----BEGIN CERTIFICATE-----"
                        onChange={(e) => patch({ ca: e.target.value })}
                      />
                    </Field>
                  )}
                  {isMysql(p.engine) && (
                    <Field label="服务器公钥 · PEM" hint="仅填写已核对的公钥，请勿粘贴私钥。">
                      <textarea
                        value={p.serverKey || ''}
                        placeholder="-----BEGIN PUBLIC KEY-----"
                        onChange={(e) => patch({ serverKey: e.target.value })}
                      />
                    </Field>
                  )}
                  {!isMysql(p.engine) && !p.tls && <small>启用 TLS 后可配置 CA 证书。</small>}
                </div>
              )}
            </>
          )}
        </div>
      </fieldset>
      {error ? (
        <p className="inline-error">
          <CircleAlert size={15} />
          {error}
        </p>
      ) : test ? (
        <p className="inline-ok">
          <CheckCircle size={16} />
          连接成功 · {test.version}
        </p>
      ) : null}
    </Modal>
  )
}
