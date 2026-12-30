import { tr } from '../i18n'
import { engineNames, isFileEngine, type Engine, type Profile } from '../model'

export const dumps = {
  postgres: { tool: 'pg_dump', ext: 'dump' },
  mysql: { tool: 'mysqldump', ext: 'sql' },
  mariadb: { tool: 'mariadb-dump', ext: 'sql' },
} as const
export const hasNativeDump = (engine: Engine): engine is keyof typeof dumps => Object.hasOwn(dumps, engine)
export const backupTitle = (engine: Engine) =>
  isFileEngine(engine) ? tr('备份 ') + engineNames[engine] : tr('备份数据库')
export function dumpIssue(p: Profile) {
  if (isFileEngine(p.engine)) return
  if (!hasNativeDump(p.engine)) return tr('当前引擎没有内置备份工具，请使用表数据导出。')
  if (p.ssh) return tr('原生备份工具不能复用当前 SSH 隧道。请使用可信直连配置，或改用表数据导出。')
  if (
    /[\0\r\n]/.test(p.user + p.host + p.database) ||
    /[,\\/]/.test(p.host) ||
    !p.database ||
    p.database.startsWith('-') ||
    (p.engine === 'postgres' && (/=/.test(p.database) || /^postgres(?:ql)?:\/\//i.test(p.database)))
  )
    return tr('当前地址或库名可能被备份工具识别为连接串或选项，已停止。')
  if (p.engine === 'mariadb' && p.serverKey && !p.tls)
    return tr('该工具不支持已配置的服务器公钥，请改用经过验证的 TLS 连接。')
}
