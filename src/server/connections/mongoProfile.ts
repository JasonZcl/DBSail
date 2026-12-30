import { tr } from '../../shared/i18n'
import { isIP } from 'node:net'
import type { Profile } from '../../shared/model'

// Build one direct endpoint only. In particular, never accept a URI that
// could introduce credentials, a socket path, seeds or driver options.
export function validateMongoProfile(p: Profile) {
  if (p.ssh) throw new Error(tr('MongoDB 当前仅支持直连。'))
  if (!isIP(p.host) && !/^[a-z0-9_][a-z0-9_.-]*$/i.test(p.host))
    throw new Error(tr('请填写 MongoDB 主机名或 IP 地址，不要粘贴连接串。'))
  for (const db of [p.database, p.authDatabase || 'admin']) {
    if (!db || /[\/\\ ."$*<>:|?\0]/.test(db) || Buffer.byteLength(db) > 63)
      throw new Error(tr('请输入有效的 MongoDB 数据库名和认证库名，分别不超过 63 字节。'))
  }
  if ((p.user && !p.user.trim()) || p.user.includes('\0')) throw new Error(tr('请检查 MongoDB 用户名。'))
}
