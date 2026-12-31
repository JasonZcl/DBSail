import { tr } from '../../shared/i18n'
import { useRef, useState } from 'react'
import {
  CheckCircle,
  CircleAlert,
  Database,
  Eye,
  EyeOff,
  FilePlus,
  FolderOpen,
  HardDriveUpload,
  PlugZap,
  Link2,
  ShieldCheck,
} from 'lucide-react'
import {
  blankProfile,
  engineNames,
  environments,
  isSearch,
  isFileEngine,
  isMysql,
  isNonSql,
  hasSchemas,
  ports,
  queryOnly,
  type Engine,
  type Profile,
  type Credentials,
  type TunnelOptions,
  type Output,
} from '../../shared/model'
import { parseConnectionUri } from '../../shared/connections/connectionUri'
import { call, message, native, readFile, uploadBackup } from '../api'
import { SchemaOptions } from './TargetDialogs'
import { EnginePicker, EngineDetails } from './EnginePicker'
import { Button, cx, Field, IconButton, Modal, Toggle } from '../primitives'
import { dismiss, get } from '../state'
import { saveProfile, showProfile } from '../workbench'

export function ConnectionDialog({ profile, engine }: { profile?: Profile; engine?: Engine }) {
  const info = get().info!
  const formRef = useRef<HTMLDivElement>(null)
  const filesOnly = !!info.membership?.managed && info.membership.role !== 'admin'
  const [p, change] = useState<Profile>(profile ?? blankProfile(filesOnly ? 'sqlite' : (engine ?? 'mysql')))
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
  const [uriOpen, showUri] = useState(false)
  const [uriVersion, usedUri] = useState(0)
  const uriInput = useRef<HTMLInputElement>(null)
  const sqlite = p.engine === 'sqlite',
    local = isFileEngine(p.engine),
    scoped = hasSchemas(p.engine),
    oracle = p.engine === 'oracle',
    redis = p.engine === 'redis',
    mongo = p.engine === 'mongodb',
    mssql = p.engine === 'sqlserver',
    search = isSearch(p.engine),
    neo = p.engine === 'neo4j',
    prom = p.engine === 'prometheus',
    firebird = p.engine === 'firebird',
    quest = p.engine === 'questdb',
    clickhouse = p.engine === 'clickhouse'
  const edit = !!profile?.id
  const initialize = local && creating && !recover
  const needsWrite = initialize && p.readOnly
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
          'authDatabase',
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
    showUri(false)
    usedUri(0)
    setPeek(false)
    memory(false)
    formRef.current?.scrollTo({ top: 0 })
    change({
      ...blankProfile(engine),
      name: p.name,
      group: p.group,
      env: p.env,
      readOnly: queryOnly(engine) || p.env === 'prod',
    })
    pass(undefined)
    sshPass(undefined)
    setTest(undefined)
    setError('')
    create(isFileEngine(engine) && !native)
    restore(false)
    setSource(undefined)
    advancedSet(false)
  }
  function fillFromUrl() {
    try {
      const parsed = parseConnectionUri(uriInput.current?.value ?? '', p.engine)
      const next = parsed.profile
      change({
        ...next,
        name: p.name,
        group: p.group,
        env: p.env,
        readOnly: next.readOnly || p.env === 'prod' || p.readOnly,
      })
      pass(parsed.password)
      sshPass(undefined)
      memory(false)
      setPeek(false)
      setTest(undefined)
      setError('')
      create(false)
      restore(false)
      setSource(undefined)
      advancedSet(false)
      usedUri((n) => n + 1)
      showUri(false)
      formRef.current?.scrollTo({ top: 0 })
    } catch (e) {
      setError(message(e))
    }
  }
  function toggleUri() {
    setTest(undefined)
    setError('')
    showUri((v) => !v)
    formRef.current?.scrollTo({ top: 0 })
  }
  async function chooseBackup() {
    const f = native
      ? await native.action(sqlite ? 'choose-file' : 'choose-duckdb')
      : await readFile(sqlite ? '.db,.db3,.sqlite,.sqlite3' : '.duckdb,.ddb')
    if (!f) return
    if (typeof f !== 'string' && (f.size < 512 || f.size > 2 * 1024 * 1024 * 1024)) {
      setError(tr('请选择有效的 ') + engineNames[p.engine] + tr(' 备份文件，最大 2 GiB。'))
      return
    }
    setSource(f)
    const base = (typeof f === 'string' ? f : f.name)
      .split(/[\\/]/)
      .pop()!
      .replace(/\.[^.]+$/, '')
    patch({
      file: native ? '' : base + (sqlite ? '_restored.db' : '_restored.duckdb'),
      name: p.name || base + tr(' 恢复副本'),
    })
  }
  const pgDatabase = p.database.trim() || 'postgres'
  const pgSchema = p.schema.trim() || 'public'
  const pgStats = test?.schemaStats?.find((s) => s.name === pgSchema)
  const systemSchema = pgSchema.startsWith('pg_') || pgSchema === 'information_schema'
  const pgUnavailable = !!test?.schemaStats && !pgStats && !systemSchema
  const run = async (action: 'test' | 'save', target?: string) => {
    if (busy) return
    setError('')
    setBusy(action)
    const data: Credentials = {
      profile: p.engine === 'postgres' ? { ...p, schema: pgSchema } : p,
      password,
      sshSecret: ssh ? sshSecret : undefined,
      remember,
      create: local && creating,
    }
    try {
      if (recover && local) {
        if (!source || !p.file.trim()) throw new Error(tr('请选择备份文件和恢复位置'))
        const abort = new AbortController()
        controller.current = abort
        setUpload(0)
        const profile =
          typeof source === 'string'
            ? await call('restore', { profile: p, source })
            : await uploadBackup(p, source, setUpload, abort.signal)
        await showProfile(profile)
      } else if (action === 'test') {
        // Discover usable schemas even if the default public schema is missing.
        // On save, the selected schema must still pass the server's normal check.
        const inspect = p.engine === 'postgres' && (target !== undefined || !systemSchema)
        const res = await call(
          'test',
          inspect
            ? {
                ...data,
                profile: { ...p, database: target ?? pgDatabase, schema: '' },
              }
            : data,
        )
        if (target !== undefined) {
          const schema = res.schemas.includes('public') ? 'public' : (res.schemas[0] ?? '')
          change((prev) => ({ ...prev, database: target, schema }))
        }
        setTest(res)
      } else {
        if (local ? !creating : p.database.trim() || scoped || clickhouse || quest || search || neo || prom)
          await call('test', data)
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
      title={edit ? tr('编辑连接') : tr('新建连接')}
      icon={Database}
      width={edit ? 680 : 888}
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
              disabled={!!busy || uriOpen || (local && creating)}
              onClick={() => run('test')}
            >
              {tr('测试连接')}
            </Button>
          )}
          {!edit && !filesOnly && (
            <Button
              icon={Link2}
              tone={uriOpen ? 'soft' : 'ghost'}
              disabled={!!busy}
              aria-expanded={uriOpen}
              onClick={toggleUri}
            >
              {tr('从 URL 填写')}
            </Button>
          )}
          {busy && recover && (
            <small>
              {native || upload === 100 ? tr('正在检查并恢复备份…') : tr('正在上传备份 · ') + upload + '%'}
            </small>
          )}
          <span className="grow" />
          <Button
            disabled={!!busy && (!recover || !!native || upload === 100)}
            onClick={() => (busy ? controller.current?.abort() : dismiss())}
          >
            {busy && recover && !native && upload < 100 ? tr('取消上传') : tr('取消')}
          </Button>
          <Button
            tone="primary"
            busy={busy === 'save'}
            disabled={!!busy || uriOpen || pgUnavailable || needsWrite}
            onClick={() => run('save')}
          >
            {recover ? tr('恢复并连接') : creating && local ? tr('创建并连接') : tr('保存并连接')}
          </Button>
        </>
      }
    >
      <fieldset disabled={!!busy} className={cx('connection-layout', edit && 'editing')}>
        {!edit && (
          <EnginePicker filesOnly={filesOnly} key={uriVersion} value={p.engine} onChange={engineChange} />
        )}
        <div className="connection-scroll" ref={formRef}>
          {filesOnly && <p className="muted">{tr('服务器连接由团队管理员统一分发。')}</p>}
          {uriOpen && (
            <div className="connection-uri">
              <label htmlFor="connection-uri">{tr('粘贴数据库连接 URL')}</label>
              <div className="row">
                <input
                  type="password"
                  id="connection-uri"
                  ref={uriInput}
                  autoFocus
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder="postgresql://user:password@host:5432/database"
                  onChange={() => setError('')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      fillFromUrl()
                    }
                  }}
                />
                <Button tone="primary" onClick={fillFromUrl}>
                  {tr('填入表单')}
                </Button>
              </div>
              <small>
                {tr(
                  '支持 MySQL、MariaDB、PostgreSQL、MongoDB、Redis 和 Bolt 单主机地址。可使用前三种数据库的 JDBC URL。',
                )}
              </small>
              <small>
                {tr('只在本机解析，替换当前服务器和认证设置。不会自动连接，也不会保存原始 URL。')}
              </small>
            </div>
          )}
          <EngineDetails engine={p.engine} />
          {!uriOpen && uriVersion > 0 && !test && (
            <div className="uri-applied" role="status">
              <CheckCircle size={15} />
              {tr('已填入连接设置，请核对主机、账号与加密选项。')}{' '}
              {p.tls ? tr('TLS 已开启') : tr('TLS 未开启')}
            </div>
          )}
          <div className="form-grid">
            <Field label={tr('连接名称')} className="span2">
              <input
                value={p.name}
                autoFocus
                onChange={(e) => patch({ name: e.target.value })}
                placeholder={local ? tr('例如 本地项目') : tr('例如 开发环境 · 订单服务')}
              />
            </Field>
            <Field label={tr('分组')}>
              <input
                maxLength={48}
                aria-label={tr('连接分组')}
                placeholder={tr('未分组')}
                list="connection-groups"
                value={p.group ?? ''}
                onChange={(e) => patch({ group: e.target.value })}
              />
              <datalist id="connection-groups">
                {[
                  ...new Set(
                    get()
                      .profiles.map((x) => x.group)
                      .filter(Boolean),
                  ),
                ].map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
            </Field>
            <Field label={tr('环境')}>
              <select
                value={p.env}
                onChange={(e) =>
                  patch({
                    env: e.target.value as Profile['env'],
                    readOnly: e.target.value === 'prod' || (!initialize && p.readOnly),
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
                        patch({ file: '', schema: 'main', readOnly: p.env === 'prod' || p.readOnly })
                      }}
                      className={cx(!creating && 'active')}
                    >
                      {tr('打开已有文件')}
                    </button>
                    <button
                      onClick={() => {
                        create(true)
                        restore(false)
                        patch({ file: '', schema: 'main', readOnly: p.env === 'prod' })
                      }}
                      className={cx(creating && !recover && 'active')}
                    >
                      {tr('新建数据库')}
                    </button>
                    <button
                      className={cx(recover && 'active')}
                      onClick={() => {
                        create(true)
                        restore(true)
                        setSource(undefined)
                        patch({ file: '', schema: 'main', readOnly: p.env === 'prod' })
                      }}
                    >
                      {tr('从备份恢复')}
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
                        : tr('选择 ') + engineNames[p.engine] + tr(' 备份文件')}
                      <small>
                        {sqlite
                          ? tr('只读取备份，校验后生成独立新库。支持未加密的 SQLite 文件，最大 2 GiB。')
                          : tr('请选已正常关闭的可信 DuckDB 文件，最大 2 GiB。校验后会创建独立副本。')}
                      </small>
                    </span>
                  </button>
                )}
                <Field
                  label={
                    recover
                      ? tr('恢复到新文件')
                      : native
                        ? engineNames[p.engine] + tr(' 文件')
                        : tr('工作区文件名')
                  }
                  hint={
                    !native
                      ? recover
                        ? tr('备份会上传到当前账号的工作区。同名数据库不会被覆盖。')
                        : info.linked
                          ? edit
                            ? tr('与桌面端使用同一个数据库文件，请在桌面端更换路径。')
                            : tr('文件保存在本机浏览器工作区。保存连接后，可在桌面端打开同一个文件。')
                          : sqlite
                            ? tr('浏览器版使用服务端独立工作区中的 .db 或 .sqlite 文件。')
                            : tr('浏览器版使用服务端独立工作区中的 .duckdb 或 .ddb 文件。')
                      : creating
                        ? tr('创建新文件，不会覆盖现有数据库。')
                        : ''
                  }
                >
                  <div className="row">
                    <input
                      className="grow"
                      readOnly={edit && info.linked}
                      title={edit && info.linked ? tr('请在桌面端更换数据库文件。') : undefined}
                      value={p.file}
                      onChange={(e) => patch({ file: e.target.value })}
                      placeholder={
                        native
                          ? creating
                            ? tr('选择新文件位置')
                            : tr('选择本机数据库文件')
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
                        {creating ? tr('选择保存位置') : tr('浏览文件')}
                      </Button>
                    )}
                  </div>
                </Field>
                {!sqlite && !creating && (
                  <Field label={tr('架构')} hint={tr('默认为 main。测试连接后可选择已有架构。')}>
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
                <Field label={tr('主机')} className="span3">
                  <input
                    value={p.host}
                    onChange={(e) => patch({ host: e.target.value })}
                    placeholder="127.0.0.1"
                  />
                </Field>
                <Field label={tr('端口')}>
                  <input
                    type="number"
                    min="1"
                    max="65535"
                    value={p.port || ''}
                    onChange={(e) => patch({ port: Number(e.target.value) })}
                  />
                </Field>
                <Field
                  label={tr('用户名')}
                  className="span2"
                  hint={
                    p.engine === 'oceanbase'
                      ? tr('使用 MySQL 模式租户，例如 app@tenant。')
                      : redis
                        ? tr('ACL 用户名，默认使用 default。')
                        : prom
                          ? tr('留空可使用 Bearer 令牌或匿名访问。')
                          : mongo || search
                            ? tr('未启用认证时可留空。')
                            : undefined
                  }
                >
                  <input
                    aria-label={tr('用户名')}
                    placeholder={p.engine === 'oceanbase' ? tr('用户名@租户名') : undefined}
                    autoComplete="off"
                    value={p.user}
                    onChange={(e) => patch({ user: e.target.value })}
                  />
                </Field>
                <Field label={prom && !p.user ? tr('Bearer 令牌') : tr('密码')} className="span2">
                  <div className="password-wrap">
                    <input
                      type={peek ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={password ?? ''}
                      placeholder={
                        profile?.hasPassword && profile.authDatabase === p.authDatabase
                          ? tr('保留已有密码')
                          : prom && !p.user
                            ? tr('可选，使用 HTTPS 发送')
                            : tr('输入密码')
                      }
                      onChange={(e) => {
                        pass(e.target.value)
                        setTest(undefined)
                      }}
                    />
                    <IconButton
                      small
                      title={peek ? tr('隐藏密码') : tr('显示密码')}
                      type="button"
                      icon={peek ? EyeOff : Eye}
                      onClick={() => setPeek(!peek)}
                    />
                  </div>
                </Field>
                <Field
                  label={
                    prom
                      ? tr('路径前缀')
                      : search
                        ? tr('索引范围')
                        : oracle
                          ? tr('服务名')
                          : redis
                            ? tr('数据库编号')
                            : tr('数据库')
                  }
                  className={scoped || mongo ? 'span2' : 'full'}
                  hint={
                    prom
                      ? tr('默认使用 /，反向代理可填写 /prometheus 等前缀。无需添加 /api/v1。')
                      : firebird
                        ? tr('填写服务器的数据库别名或 .fdb 完整路径。使用 Firebird 原生加密直连。')
                        : search
                          ? tr('填写单个索引或使用 * 通配，例如 logs-*。支持开放索引、别名和数据流。')
                          : quest
                            ? tr('使用 PGWire 端口，默认 8812，数据库名通常为 qdb。')
                            : neo
                              ? tr('使用 Bolt 端口，默认 7687。测试连接后可选择数据库。')
                              : redis
                                ? tr('输入非负整数，默认使用 0。支持 Redis 单机直连。')
                                : oracle
                                  ? tr('使用服务名直连，例如 FREEPDB1。')
                                  : p.engine === 'postgres'
                                    ? tr('测试连接后可选择数据库和架构，并查看对象数量。')
                                    : scoped
                                      ? tr('切换数据库后重新测试可更新架构列表。')
                                      : clickhouse
                                        ? tr('请使用 HTTP 端口（通常为 8123）或 HTTPS 端口（通常为 8443）。')
                                        : tr('测试连接后可从下拉列表选择数据库。')
                  }
                >
                  <input
                    list="databases"
                    value={p.database}
                    onChange={(e) => patch({ database: e.target.value })}
                    placeholder={blankProfile(p.engine).database || tr('输入数据库名')}
                  />
                  <datalist id="databases">
                    {test?.databases.map((d) => (
                      <option key={d} value={d} />
                    ))}
                  </datalist>
                </Field>
                {mongo && (
                  <Field
                    label={tr('认证库')}
                    className="span2"
                    hint={tr('用户创建时所在的数据库，默认 admin。')}
                  >
                    <input
                      aria-label={tr('认证库')}
                      value={p.authDatabase ?? ''}
                      placeholder="admin"
                      onChange={(e) => patch({ authDatabase: e.target.value })}
                    />
                  </Field>
                )}
                {scoped && (
                  <Field
                    label={tr('架构')}
                    className="span2"
                    hint={
                      mssql
                        ? tr('工作台自动限定架构。手写 SQL 请指定架构。')
                        : oracle
                          ? tr('留空使用用户名对应的架构，注意大小写。')
                          : undefined
                    }
                  >
                    <input
                      list="schemas"
                      value={p.schema}
                      onChange={(e) => patch({ schema: e.target.value })}
                      placeholder={
                        oracle ? p.user.toUpperCase() || tr('当前用户') : blankProfile(p.engine).schema
                      }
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
              label={tr('只读连接')}
              checked={p.readOnly}
              disabled={(initialize && p.env !== 'prod') || queryOnly(p.engine)}
              onChange={(v) => patch({ readOnly: v })}
              description={
                needsWrite
                  ? tr('新建数据库需要写入文件。请确认目标后关闭只读，或打开已有文件。')
                  : prom
                    ? tr('通过 HTTP API 只读查询指标，可直接输入 PromQL。')
                    : search
                      ? tr('使用 HTTP 或 HTTPS 直连。建议授予索引读取和查看元数据权限。')
                      : neo
                        ? tr('允许只读 Cypher 查询，建议使用只读账号。')
                        : quest
                          ? tr('支持时序 SQL 和数据导出，建议使用 PGWire 只读账号。')
                          : redis
                            ? tr('仅扫描键和查看值、类型与剩余有效期。')
                            : mongo
                              ? tr('直连单个节点，支持筛选文档、查看索引与导出匹配结果。')
                              : clickhouse
                                ? tr('支持查询、浏览、导出和作为传输来源。')
                                : p.engine === 'duckdb'
                                  ? tr('同一文件有写连接时不能另开连接。多个只读连接可共享文件。')
                                  : (p.engine === 'tidb' || mssql || oracle) && p.readOnly
                                    ? tr('工作台限制写入。请同时使用仅有查询权限的 ') +
                                      engineNames[p.engine] +
                                      tr(' 账号。')
                                    : p.env === 'prod'
                                      ? tr('建议使用仅有查询权限的生产账号。')
                                      : undefined
              }
            />
            {!local && (
              <>
                <Toggle
                  label={prom && !p.user ? tr('记住令牌') : tr('记住密码')}
                  checked={remember}
                  disabled={!info.canSavePassword}
                  onChange={memory}
                  description={
                    !info.canSavePassword
                      ? tr('此工作区仅临时保留会话凭据。')
                      : info.linked
                        ? tr('由桌面端使用本机系统加密存储，两端共用。')
                        : tr('使用本机系统加密存储。')
                  }
                />
                {!firebird && (
                  <>
                    <Toggle
                      label={tr('使用 TLS 加密连接')}
                      checked={p.tls}
                      description={
                        oracle
                          ? tr('启用后使用 TCPS 并验证服务器证书。')
                          : mssql
                            ? tr('使用 SQL Server 身份验证。启用 TLS 时须信任服务器证书。')
                            : undefined
                      }
                      onChange={(v) => {
                        const secure = clickhouse ? 8443 : oracle ? 2484 : undefined
                        const standard = ports[p.engine]
                        const port =
                          secure && p.port === (v ? standard : secure) ? (v ? secure : standard) : p.port
                        patch({ tls: v, port })
                        if (v) advancedSet(true)
                      }}
                    />
                    {native && !oracle && (!isNonSql(p.engine) || search) && (
                      <Toggle
                        label={tr('通过 SSH 隧道连接')}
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
                          ssh
                            ? tr('上方数据库地址需填写跳板机可访问的地址。SSH 凭据仅本次会话有效。')
                            : undefined
                        }
                      />
                    )}
                    {ssh && native && (
                      <div className="form-grid ssh-options">
                        <Field label={tr('SSH 主机')} className="span3">
                          <input
                            autoComplete="off"
                            value={ssh.host}
                            placeholder="jump.example.com"
                            onChange={(e) => sshPatch({ host: e.target.value })}
                          />
                        </Field>
                        <Field label={tr('SSH 端口')}>
                          <input
                            type="number"
                            min="1"
                            max="65535"
                            value={ssh.port || ''}
                            onChange={(e) => sshPatch({ port: Number(e.target.value) })}
                          />
                        </Field>
                        <Field label={tr('SSH 用户名')} className="span2">
                          <input
                            autoComplete="off"
                            value={ssh.user}
                            onChange={(e) => sshPatch({ user: e.target.value })}
                          />
                        </Field>
                        <Field label={tr('SSH 认证方式')} className="span2">
                          <select
                            aria-label={tr('SSH 认证方式')}
                            value={ssh.auth}
                            onChange={(e) =>
                              sshPatch({ auth: e.target.value as TunnelOptions['auth'], keyFile: undefined })
                            }
                          >
                            <option value="key">{tr('私钥文件')}</option>
                            <option value="agent">SSH Agent</option>
                            <option value="password">{tr('密码')}</option>
                          </select>
                        </Field>
                        {ssh.auth === 'key' && (
                          <Field label={tr('私钥路径')} className="full">
                            <div className="row">
                              <input
                                className="grow"
                                value={ssh.keyFile ?? ''}
                                placeholder={tr('请选择本机私钥')}
                                readOnly
                              />
                              <Button
                                icon={FolderOpen}
                                onClick={async () => {
                                  const path = await native?.action('choose-key')
                                  if (path) sshPatch({ keyFile: path })
                                }}
                              >
                                {tr('选择私钥')}
                              </Button>
                            </div>
                          </Field>
                        )}
                        {ssh.auth !== 'agent' && (
                          <Field
                            label={ssh.auth === 'key' ? tr('私钥口令') : tr('SSH 密码')}
                            className="full"
                          >
                            <input
                              autoComplete="new-password"
                              type="password"
                              placeholder={
                                ssh.auth === 'key' ? tr('未加密私钥可留空') : tr('仅在本次会话中使用')
                              }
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
                          <small className="full muted">
                            {tr('使用已在系统 SSH Agent 加载的密钥进行认证。')}
                          </small>
                        )}
                        <Field
                          label={tr('SSH 主机指纹')}
                          className="full"
                          hint={tr('请向管理员获取并独立核对主机的 SHA256 指纹。指纹不符会终止连接。')}
                        >
                          <input
                            aria-label={tr('SSH 主机指纹')}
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
                      {advanced ? tr('收起') : tr('配置')}
                      {tr('证书')}
                      {isMysql(p.engine) ? tr('与公钥') : ''}
                    </button>
                    {advanced && (
                      <div className="column">
                        {p.tls && (
                          <Field label={tr('CA 证书 · PEM')} hint={tr('留空使用系统信任的证书。')}>
                            <textarea
                              value={p.ca}
                              placeholder="-----BEGIN CERTIFICATE-----"
                              onChange={(e) => patch({ ca: e.target.value })}
                            />
                          </Field>
                        )}
                        {isMysql(p.engine) && (
                          <Field
                            label={tr('服务器公钥 · PEM')}
                            hint={tr('仅填写已核对的公钥，请勿粘贴私钥。')}
                          >
                            <textarea
                              value={p.serverKey || ''}
                              placeholder="-----BEGIN PUBLIC KEY-----"
                              onChange={(e) => patch({ serverKey: e.target.value })}
                            />
                          </Field>
                        )}
                        {!isMysql(p.engine) && !p.tls && <small>{tr('启用 TLS 后可配置 CA 证书。')}</small>}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </fieldset>
      {error ? (
        <p className="inline-error">
          <CircleAlert size={15} />
          {error}
        </p>
      ) : test?.schemaStats ? (
        <div className="pg-probe">
          <div className="inline-ok" role="status">
            <CheckCircle size={15} />
            {tr('连接成功 · ')}
            {test.version}
            {pgUnavailable && (
              <span className="pg-unavailable">
                {test.schemaStats.length
                  ? tr('架构「{0}」不可用，请另选架构。', pgSchema)
                  : tr('当前账号没有可访问的用户架构。')}
              </span>
            )}
            {pgStats && !pgStats.tables && !pgStats.views && <span>{tr('当前架构没有表或视图')}</span>}
          </div>
          <div className="pg-pickers">
            <select
              aria-label={tr('选择数据库')}
              disabled={!!busy}
              value={pgDatabase}
              onChange={(e) => run('test', e.target.value)}
            >
              {[...new Set([pgDatabase, ...test.databases])].map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
            <select
              aria-label={tr('选择架构')}
              disabled={!!busy || !test.schemaStats.length}
              value={pgSchema}
              onChange={(e) => change({ ...p, schema: e.target.value })}
            >
              {!pgStats && (
                <option value={pgSchema} disabled={pgUnavailable}>
                  {pgUnavailable ? tr('选择架构') : pgSchema}
                </option>
              )}
              <SchemaOptions stats={test.schemaStats} />
            </select>
          </div>
        </div>
      ) : test ? (
        <p className="inline-ok">
          <CheckCircle size={16} />
          {tr('连接成功 · ')}
          {test.version}
        </p>
      ) : null}
    </Modal>
  )
}
