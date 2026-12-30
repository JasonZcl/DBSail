import { tr } from '../../shared/i18n'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import type { Client, ClientChannel, ConnectConfig } from 'ssh2'
import type { Profile, TunnelOptions } from '../../shared/model'

// Use one authenticated transport per database session. Cancellation opens
// another direct-tcpip channel on it. No local listening port is needed.
export class Tunnel {
  private client?: Client
  private connection?: Promise<Client>
  private disconnected = false
  constructor(
    private profile: Profile,
    private secret?: string,
  ) {}
  private async identity(ssh: TunnelOptions): Promise<ConnectConfig> {
    switch (ssh.auth) {
      case 'agent': {
        const agent =
          process.env.SSH_AUTH_SOCK || (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : '')
        if (!agent) throw new Error(tr('请先启动 SSH Agent 并加载身份密钥。'))
        return { agent }
      }
      case 'password': {
        if (!this.secret) throw new Error(tr('请填写 SSH 密码'))
        return { password: this.secret }
      }
      case 'key': {
        if (!ssh.keyFile) throw new Error(tr('请选择 SSH 私钥文件'))
        const file = await open(ssh.keyFile, 'r').catch(() => {
          throw new Error(tr('无法打开 SSH 私钥，请检查所选文件。'))
        })
        try {
          const info = await file.stat()
          if (!info.isFile() || !info.size || info.size > 256 * 1024)
            throw new Error(tr('私钥文件无效，最大 256 KB。'))
          const privateKey = await file.readFile()
          return { privateKey, passphrase: this.secret || undefined }
        } finally {
          await file.close()
        }
      }
    }
  }
  private async start() {
    const ssh = this.profile.ssh!
    const auth = await this.identity(ssh)
    const { Client } = await import('ssh2')
    if (this.disconnected) throw new Error(tr('SSH 隧道已关闭'))
    const client = (this.client = new Client())
    let mismatch = false,
      ready = false
    return new Promise<Client>((resolve, reject) => {
      const fail = (msg: string) => {
        if (!ready) reject(new Error(msg))
      }
      client.on('error', (error: Error & { level?: string }) => {
        if (mismatch) return fail(tr('SSH 主机指纹不匹配，连接已终止。请向管理员核对主机密钥。'))
        if (error.level === 'client-authentication')
          return fail(
            ssh.auth === 'agent'
              ? tr('SSH Agent 身份验证失败，请检查已加载的密钥。')
              : tr('SSH 身份验证失败，请检查用户名与凭据。'),
          )
        if (!ready) fail(tr('SSH 连接失败，请检查跳板机地址、端口和网络。'))
      })
      client.once('close', () => {
        this.disconnected = true
        fail(mismatch ? tr('SSH 主机指纹不匹配，连接已终止。') : tr('SSH 连接已关闭'))
      })
      client.once('ready', () => {
        ready = true
        resolve(client)
      })
      try {
        client.connect({
          ...auth,
          host: ssh.host,
          port: ssh.port,
          username: ssh.user,
          readyTimeout: 12000,
          keepaliveInterval: 15000,
          keepaliveCountMax: 3,
          hostVerifier: (key: Buffer) => {
            const actual = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
            mismatch = actual !== ssh.fingerprint
            return !mismatch
          },
        })
      } catch {
        fail(
          ssh.auth === 'key'
            ? tr('SSH 私钥解析失败，请检查文件格式和私钥口令。')
            : tr('SSH 无法启动，请检查隧道配置。'),
        )
      }
    })
  }
  async stream() {
    if (this.disconnected) throw new Error(tr('SSH 隧道已断开，请重新连接'))
    const client = await (this.connection ??= this.start())
    const channel = await new Promise<ClientChannel>((resolve, reject) => {
      client.forwardOut('127.0.0.1', 0, this.profile.host, this.profile.port, (error, stream) => {
        if (error) reject(new Error(tr('无法通过 SSH 访问数据库，请检查转发权限和跳板机所见的地址。')))
        else resolve(stream)
      })
    })
    // pg uses a socket-shaped stream. The channel has completed its network
    // connection by the time forwardOut resolves.
    return Object.assign(channel, {
      setNoDelay: () => channel,
      setKeepAlive: () => channel,
      connect: () => {
        queueMicrotask(() => channel.emit('connect'))
        return channel
      },
    })
  }
  close() {
    this.disconnected = true
    this.client?.end()
  }
}
