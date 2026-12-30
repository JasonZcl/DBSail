import { external, enterprise } from '../fixtures/instances'
import test from 'node:test'
import assert from 'node:assert/strict'
import ssh from 'ssh2'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { Tunnel } from '../../src/server/connections/ssh'
import { Service } from '../../src/server/service'
import { spawnNode } from '../../src/server/bridge'
import { isPg, blankProfile, type Profile } from '../../src/shared/model'
import { localJump } from '../fixtures/sshLab'

test('SSH requires host pin before authentication and reuses one verified transport for separate channels', async (t) => {
  const echo = createServer((s) => {
    s.on('error', () => {})
    s.pipe(s)
  })
  echo.listen(0, '127.0.0.1')
  await once(echo, 'listening')
  const port = (echo.address() as AddressInfo).port
  const lab = await localJump([port])
  t.after(() => {
    lab.close()
    echo.close()
  })
  const profile = { ...blankProfile('mysql'), database: 'test', port, ssh: lab.profile }
  const wrong = new Tunnel(
    { ...profile, ssh: { ...profile.ssh, fingerprint: 'SHA256:' + 'a'.repeat(43) } },
    lab.password,
  )
  await assert.rejects(wrong.stream(), /指纹不匹配/)
  wrong.close()
  assert.equal(lab.authentications, 0)
  const actual = new Tunnel(profile, lab.password)
  try {
    for (const content of ['query-test', 'cancel-test']) {
      const channel = await actual.stream()
      const reply = once(channel, 'data')
      channel.write(content)
      assert.equal((await reply)[0].toString(), content)
      channel.end()
    }
    assert.equal(lab.authentications, 1)
    assert.equal(lab.forwards, 2)
  } finally {
    actual.close()
  }
})
test('SSH key authentication supports an encrypted local key and fails closed for the wrong passphrase', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-jump-'))
  const passphrase = randomBytes(12).toString('hex')
  const key = ssh.utils.generateKeyPairSync('ed25519', { cipher: 'aes256-ctr', passphrase, rounds: 16 })
  const path = join(root, 'test.pem')
  writeFileSync(path, key.private, { mode: 0o600 })
  const lab = await localJump([], key.public)
  t.after(() => {
    lab.close()
    rmSync(root, { recursive: true, force: true })
  })
  const profile: Profile = {
    ...blankProfile('postgres'),
    ssh: { ...lab.profile, keyFile: path, auth: 'key' },
  }
  const bad = new Tunnel(profile, 'not-the-test-key')
  await assert.rejects(bad.stream(), /私钥解析失败/)
  bad.close()
  const good = new Tunnel(profile, passphrase)
  try {
    // The test jump service accepts the key but has no permitted destinations.
    await assert.rejects(good.stream(), /转发权限/)
    assert.ok(lab.authentications > 0)
  } finally {
    good.close()
  }
})
test('Web sessions reject tunneling and a change in jump identity clears both database and SSH passwords', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-secret-'))
  const opts = { user: 'test', spawn: spawnNode, root, shared: join(root, 'team') }
  const svc = new Service({ ...opts, mode: 'desktop' })
  const web = new Service({ ...opts, mode: 'local', root: join(root, 'web') })
  t.after(async () => {
    await svc.close()
    await web.close()
    rmSync(root, { recursive: true, force: true })
  })
  const password = randomBytes(22).toString('hex')
  const sshSecret = randomBytes(22).toString('hex')
  const profile: Profile = {
    ...blankProfile('postgres'),
    ssh: {
      host: 'localhost',
      port: 22,
      user: 'test',
      auth: 'password',
      fingerprint: 'SHA256:' + 'a'.repeat(43),
    },
  }
  assert.match((await web.request('test', { profile })).error!, /桌面/)
  assert.match((await web.request('save', { profile })).error!, /桌面/)
  const saved = (await svc.request('save', { profile, password, sshSecret })).data as Profile
  assert.ok(saved.hasPassword)
  const json = readFileSync(join(root, 'connections.json'), 'utf8')
  assert.equal(json.includes(password) || json.includes(sshSecret), false)
  const edited = (
    await svc.request('save', { profile: { ...saved, ssh: { ...profile.ssh!, host: '127.0.0.1' } } })
  ).data as Profile
  assert.equal(edited.hasPassword, false)
  assert.equal((await svc.request('connect', { id: saved.id })).code, 'SSH_PASSWORD')
})

for (const entry of [...external, ...enterprise.filter((e) => e.profile.engine === 'sqlserver')].filter(
  (e) => e.profile.host === '127.0.0.1',
)) {
  test(
    'SSH forwarding to real ' + entry.profile.engine + ' keeps cancellation inside the tunnel',
    async (t) => {
      const lab = await localJump([entry.profile.port])
      const root = mkdtempSync(join(tmpdir(), 'dbsail-sshdb-'))
      const svc = new Service({
        user: 'test',
        spawn: spawnNode,
        root,
        shared: join(root, 'shared'),
        mode: 'desktop',
      })
      t.after(async () => {
        await svc.close()
        lab.close()
        rmSync(root, { recursive: true, force: true, maxRetries: 5 })
      })
      const args = { ...entry, sshSecret: lab.password, profile: { ...entry.profile, ssh: lab.profile } }
      const probe = await svc.request('test', args)
      assert.ok(probe.ok, probe.error)
      const profile = (await svc.request('save', args)).data as Profile
      const id = profile.id
      const connected = await svc.request('connect', { id })
      assert.ok(connected.ok, connected.error)
      const query = (sql: string) => svc.request('execute', { id, sql, maxRows: 2 })
      const result = await query("SELECT 1 AS n, 'SSH' AS tag")
      assert.deepEqual((result.data as any).results[0].rows, [
        [entry.profile.engine === 'cockroachdb' ? '1' : 1, 'SSH'],
      ])
      const sqlserver = entry.profile.engine === 'sqlserver'
      const pending = query(
        sqlserver
          ? "WAITFOR DELAY '00:00:10'"
          : isPg(entry.profile.engine)
            ? 'SELECT pg_sleep(10)'
            : 'SELECT SLEEP(10)',
      )
      await new Promise((resolve) => setTimeout(resolve, 350))
      assert.ok((await svc.request('cancel', { id })).ok)
      const stopped = await pending
      assert.match(stopped.error!, /取消/)
      // SQL Server sends an attention on the same TDS socket.
      assert.ok(lab.forwards >= (sqlserver ? 2 : 3))
      assert.deepEqual(((await query('SELECT 2')).data as any).results[0].rows, [
        [entry.profile.engine === 'cockroachdb' ? '2' : 2],
      ])
    },
  )
}

test('OpenSSH agent transport uses a private test socket and signs with an ephemeral in-memory identity', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-agent-'))
  const pipe =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\dbsail-test-' + randomBytes(20).toString('hex')
      : join(root, 'agent.sock')
  const identity = ssh.utils.generateKeyPairSync('ed25519')
  const key = ssh.utils.parseKey(identity.private)
  if (key instanceof Error) throw key
  let signed = 0
  const agent = createServer((socket) => {
    const protocol = new ssh.AgentProtocol(false)
    socket.on('error', () => protocol.destroy())
    protocol.on('error', () => socket.destroy())
    protocol.on('identities', (req) => protocol.getIdentitiesReply(req, [key]))
    protocol.on('sign', (req, pub, data) => {
      if (!key.getPublicSSH().equals(pub.getPublicSSH())) return protocol.failureReply(req)
      const sig = key.sign(data)
      if (sig instanceof Error) return protocol.failureReply(req)
      signed++
      protocol.signReply(req, sig)
    })
    socket.pipe(protocol).pipe(socket)
  })
  const saved = process.env.SSH_AUTH_SOCK
  t.after(async () => {
    if (saved === undefined) delete process.env.SSH_AUTH_SOCK
    else process.env.SSH_AUTH_SOCK = saved
    await new Promise<void>((resolve) => agent.close(() => resolve()))
    rmSync(root, { force: true, recursive: true })
  })
  agent.listen(pipe)
  await once(agent, 'listening')
  process.env.SSH_AUTH_SOCK = pipe
  const lab = await localJump([], identity.public)
  const tunnel = new Tunnel({ ...blankProfile('postgres'), ssh: { ...lab.profile, auth: 'agent' } })
  try {
    await assert.rejects(tunnel.stream(), /转发权限/)
    assert.equal(signed, 1)
    assert.ok(lab.authentications > 0)
  } finally {
    tunnel.close()
    lab.close()
  }
})
