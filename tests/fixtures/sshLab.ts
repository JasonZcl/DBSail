import ssh from 'ssh2'
import type { Connection } from 'ssh2'
import { createHash, randomBytes } from 'node:crypto'
import { connect, type AddressInfo } from 'node:net'

export async function localJump(ports: number[], key?: string) {
  const identity = ssh.utils.generateKeyPairSync('ed25519')
  const pub = ssh.utils.parseKey(identity.public)
  if (pub instanceof Error) throw pub
  const userKey = key ? ssh.utils.parseKey(key) : undefined
  if (userKey instanceof Error) throw userKey
  const password = randomBytes(22).toString('hex')
  const fingerprint =
    'SHA256:' + createHash('sha256').update(pub.getPublicSSH()).digest('base64').replace(/=+$/, '')
  const sessions = new Set<Connection>()
  let forwarding = 0,
    auth = 0
  const server = new ssh.Server({ hostKeys: [identity.private] }, (client) => {
    sessions.add(client)
    client.on('error', () => {})
    client.once('close', () => sessions.delete(client))
    client.on('authentication', (ctx) => {
      if (ctx.username !== 'dbsail') return ctx.reject()
      if (ctx.method === 'password' && ctx.password === password) {
        auth++
        ctx.accept()
        return
      }
      if (
        ctx.method === 'publickey' &&
        userKey &&
        ctx.key.data.equals(userKey.getPublicSSH()) &&
        (!ctx.signature || userKey.verify(ctx.blob!, ctx.signature))
      ) {
        auth++
        ctx.accept()
        return
      }
      ctx.reject()
    })
    client.on('ready', () => {
      client.on('tcpip', (accept, reject, info) => {
        if (info.destIP !== '127.0.0.1' || !ports.includes(info.destPort)) return reject()
        const dest = connect({ host: '127.0.0.1', port: info.destPort })
        dest.once('error', () => reject())
        dest.once('connect', () => {
          forwarding++
          const stream = accept()
          dest.removeAllListeners('error')
          dest.on('error', () => stream.destroy())
          stream.on('error', () => dest.destroy())
          stream.on('close', () => dest.destroy())
          stream.pipe(dest).pipe(stream)
        })
      })
    })
  })
  await new Promise<void>((res, rej) => {
    server.once('error', rej)
    server.listen(0, '127.0.0.1', res)
  })
  const port = (server.address() as AddressInfo).port
  return {
    profile: { host: '127.0.0.1', port, user: 'dbsail', auth: 'password' as const, fingerprint },
    password,
    get forwards() {
      return forwarding
    },
    get authentications() {
      return auth
    },
    close: () => {
      for (const c of sessions) c.end()
      server.close()
    },
  }
}
