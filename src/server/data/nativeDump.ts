import { tr } from '../../shared/i18n'
import { spawn } from 'node:child_process'
import { lstat, open, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { rootCertificates } from 'node:tls'
import type { Profile, TaskProgress } from '../../shared/model'
import { dumpIssue, dumps, hasNativeDump } from '../../shared/data/backup'
import { ensureRunning } from './bulk'
import { MAX_FILE_BYTES } from './files'

export type ChooseDump = (filename: string) => Promise<string | undefined>
export const clientName = (name: string) => name + (process.platform === 'win32' ? '.exe' : '')
export async function validateClient(tool: string, selected: string) {
  const name = clientName(tool)
  const matches = (value: string) =>
    process.platform === 'win32' ? basename(value).toLowerCase() === name : basename(value) === name
  if (!isAbsolute(selected) || !matches(selected) || /^[/\\]{2}/.test(selected))
    throw new Error(tr('请选择本机可信安装目录中的 ') + name + '。')
  const file = await lstat(selected).catch(() => undefined)
  if (!file?.isFile() || file.isSymbolicLink()) throw new Error(tr('备份工具必须是本机文件。'))
  const full = await realpath(selected)
  if (!matches(full) || /^[/\\]{2}/.test(full)) throw new Error(tr('备份程序的实际路径无效。'))
  return full
}
function describeError(raw: string, tool: string) {
  if (
    /access denied|permission denied|insufficient privileges|authentication failed|not allowed|requires? .* privilege/i.test(
      raw,
    )
  )
    return tr('备份工具登录失败或权限不足，请核对账号、库名和对象读取权限。')
  if (
    /server version|version mismatch|unknown (option|variable)|unrecognized option|unsupported version/i.test(
      raw,
    )
  )
    return tr('备份工具与数据库版本不兼容，请选择适配服务器的 ') + tool + '。'
  if (/ssl|tls|certificate|self.signed/i.test(raw))
    return tr('备份工具未能校验证书或建立加密连接，请核对主机名和 CA 证书。')
  if (/connect|connection|host|timeout/i.test(raw))
    return tr('备份工具无法连接数据库，请检查地址、端口和网络。')
  return tool + tr(' 备份失败，请核对工具版本、权限及磁盘空间。')
}
// Supply only the connection specified by DBSail. Neither renderer nor
// profile data is allowed to choose an executable, command line or shell.
export async function runNativeDump(
  p: Profile,
  password: string,
  selected: string,
  path: string,
  task: TaskProgress,
  signal: AbortSignal,
) {
  if (!hasNativeDump(p.engine)) throw new Error(tr('当前数据库不支持原生备份工具。'))
  const problem = dumpIssue(p)
  if (problem) throw new Error(problem)
  if (password.includes('\0')) throw new Error(tr('密码包含原生备份工具无法使用的字符。'))
  const { tool } = dumps[p.engine]
  const exe = await validateClient(tool, selected)
  const work = dirname(path)
  const env: NodeJS.ProcessEnv = {
    LANG: 'C',
    LC_ALL: 'C',
    TEMP: work,
    TMP: work,
    TMPDIR: work,
    HOME: work,
    USERPROFILE: work,
    APPDATA: work,
  }
  if (process.platform === 'win32') {
    env.SystemRoot = process.env.SystemRoot
    env.WINDIR = process.env.WINDIR
    env.PATH = dirname(exe) + ';' + join(process.env.SystemRoot!, 'System32')
  } else env.PATH = '/usr/bin:/bin'
  const ca = join(work, 'ca.pem')
  if (p.tls) await writeFile(ca, p.ca || rootCertificates.join('\n'), { flag: 'wx', mode: 0o600 })
  const endpoint = ['--host=' + p.host, '--port=' + p.port]
  let args: string[]
  if (p.engine === 'postgres') {
    Object.assign(env, {
      PGPASSWORD: password,
      PGPASSFILE: join(work, 'no-pgpass'),
      PGSSLMODE: p.tls ? 'verify-full' : 'disable',
      PGCONNECT_TIMEOUT: '15',
      PGGSSENCMODE: 'disable',
      PGAPPNAME: 'DBSail backup',
      PGCLIENTENCODING: 'UTF8',
    })
    if (p.tls) env.PGSSLROOTCERT = ca
    args = [...endpoint, '--username=' + p.user, '--no-password', '--format=custom', '--dbname=' + p.database]
  } else {
    const mysql = p.engine === 'mysql'
    env.MYSQL_PWD = password
    args = [
      '--no-defaults',
      ...(mysql ? ['--no-login-paths'] : []),
      '--protocol=TCP',
      ...endpoint,
      '--user=' + p.user,
      '--default-character-set=utf8mb4',
      '--single-transaction',
      '--quick',
      '--hex-blob',
      '--no-tablespaces',
      '--triggers',
      '--routines',
      '--events',
      '--skip-add-drop-table',
      '--skip-add-locks',
    ]
    if (mysql) {
      args.push(
        '--set-gtid-purged=OFF',
        '--column-statistics=0',
        '--ssl-mode=' + (p.tls ? 'VERIFY_IDENTITY' : 'DISABLED'),
      )
      if (!p.tls && p.serverKey) {
        const pem = join(work, 'server-public-key.pem')
        await writeFile(pem, p.serverKey, { flag: 'wx', mode: 0o600 })
        args.push('--server-public-key-path=' + pem)
      }
    } else args.push(...(p.tls ? ['--ssl', '--ssl-verify-server-cert'] : ['--skip-ssl']))
    if (p.tls) args.push('--ssl-ca=' + ca)
    args.push(p.database)
  }
  const output = await open(path, 'wx', 0o600)
  try {
    ensureRunning(task)
    if (signal.aborted) throw new Error(tr('已取消备份'))
    task.phase = 'writing'
    const child = spawn(exe, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      cwd: dirname(exe),
      env,
    })
    // Do not surface client diagnostics verbatim: they can contain server
    // messages, SQL or a local path. Never put credentials on the command line.
    let error = '',
      failed = false,
      expired = false
    child.stderr.on('data', (chunk: Buffer) => {
      if (error.length < 8192) error += chunk.toString('utf8', 0, 8192)
    })
    const closed = new Promise<number | null>((resolve) => {
      child.once('error', () => {
        failed = true
      })
      child.once('close', resolve)
    })
    const kill = () => {
      if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill()
    }
    signal.addEventListener('abort', kill, { once: true })
    const timer = setTimeout(() => {
      expired = true
      kill()
    }, 3600000)
    try {
      let head = Buffer.alloc(0),
        tail = Buffer.alloc(0)
      for await (const chunk of child.stdout) {
        ensureRunning(task)
        if (signal.aborted) throw new Error(tr('已取消备份'))
        task.done += chunk.length
        if (task.done > MAX_FILE_BYTES) throw new Error(tr('备份文件超过 2 GiB，请改用原生工具分批备份。'))
        if (head.length < 512) head = Buffer.concat([head, chunk.subarray(0, 512 - head.length)])
        if (p.engine !== 'postgres') tail = Buffer.concat([tail, chunk.subarray(-512)]).subarray(-512)
        await output.writeFile(chunk)
      }
      const code = await closed
      ensureRunning(task)
      if (signal.aborted) throw new Error(tr('已取消备份'))
      if (expired) throw new Error(tr('备份超过 60 分钟，已停止。'))
      if (failed) throw new Error(tr('无法启动 ') + tool + tr('，请检查安装目录和运行权限。'))
      if (code !== 0) throw new Error(describeError(error, tool))
      if (
        p.engine === 'postgres'
          ? head.subarray(0, 5).toString() !== 'PGDMP'
          : !/-- (MySQL|MariaDB) dump/i.test(head.toString()) || !/-- Dump completed/i.test(tail.toString())
      )
        throw new Error(tr('无法确认备份输出格式，未保留文件。请检查工具版本。'))
      await output.sync()
      return !!error.trim()
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', kill)
      kill()
      await closed
    }
  } finally {
    await output.close()
  }
}
