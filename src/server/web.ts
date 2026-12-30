import { tr } from '../shared/i18n'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { spawnNode } from './bridge'
import { startWeb } from './web/http'

const env = process.env
async function run() {
  const root = resolve(env.DBSAIL_HOME || join(homedir(), '.dbsail-web'))
  const users = env.DBSAIL_USERS ? JSON.parse(readFileSync(env.DBSAIL_USERS, 'utf8')) : undefined
  if (env.DBSAIL_USERS && (!users || typeof users !== 'object' || Array.isArray(users)))
    throw new Error(tr('团队用户文件格式错误'))
  const tls =
    env.DBSAIL_CERT && env.DBSAIL_KEY
      ? { cert: readFileSync(env.DBSAIL_CERT), key: readFileSync(env.DBSAIL_KEY) }
      : undefined
  const web = await startWeb({
    root,
    spawn: spawnNode,
    users,
    tls,
    listen: env.DBSAIL_HOST,
    origin: env.DBSAIL_ORIGIN,
    token: env.DBSAIL_TOKEN,
    hosts: env.DBSAIL_ALLOWED_HOSTS?.split(',').map((s) => s.trim()),
    port: Number(env.DBSAIL_PORT || 7321),
  })
  console.log(
    'DBSail · ' +
      (users ? tr('团队') : tr('本机')) +
      tr('工作台\n') +
      web.url +
      '\n' +
      (users ? tr('使用个人密钥进入工作区。') : tr('链接包含本次会话的密钥，请勿分享。')),
  )
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.once(sig, () => {
      web.close()
      process.exitCode = 0
    })
}
run().catch((e) => {
  console.error(e instanceof SyntaxError ? tr('请检查团队用户文件的 JSON 格式') : e.message)
  process.exitCode = 1
})
