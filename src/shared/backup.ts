import type { Engine, Profile } from './model'

export const dumps = {
  postgres: { tool: 'pg_dump', ext: 'dump' },
  mysql: { tool: 'mysqldump', ext: 'sql' },
  mariadb: { tool: 'mariadb-dump', ext: 'sql' },
} as const
export const backupTitle = (engine: Engine) => (engine === 'sqlite' ? '备份 SQLite' : '备份数据库')
export function dumpIssue(p: Profile) {
  if (p.engine === 'sqlite') return
  if (p.ssh) return '原生备份工具不能复用当前 SSH 隧道。请使用可信直连配置，或改用表数据导出。'
  if (
    /[\0\r\n]/.test(p.user + p.host + p.database) ||
    /[,\\/]/.test(p.host) ||
    !p.database ||
    p.database.startsWith('-') ||
    (p.engine === 'postgres' && (/=/.test(p.database) || /^postgres(?:ql)?:\/\//i.test(p.database)))
  )
    return '当前地址或库名可能被备份工具识别为连接串或选项，已停止。'
  if (p.engine === 'mariadb' && p.serverKey && !p.tls)
    return '该工具不支持已配置的服务器公钥，请改用经过验证的 TLS 连接。'
}
