import { isFileEngine, type Method, type Profile } from '../../../shared/model'
import { sourceId } from '../../../shared/connections/connectionScope'
import { isRead, splitSql, requiresReview } from '../../../shared/sql/statements'
import { tr } from '../../../shared/i18n'
import { Team, deny } from './team'

const configure = new Set<Method>(['save', 'test', 'remove', 'organize', 'restore', 'importProfiles'])
const change = new Set<Method>(['apply', 'beginImport', 'import', 'importBatch', 'finishImport', 'transfer'])
const viewerDenied = new Set<Method>([
  'resetDemo',
  'backup',
  'exportTable',
  'indexExport',
  'mongoExport',
  'shareReport',
])

// Only validated API requests enter this function. A role cannot be selected
// through a client profile. The corresponding driver also sees readOnly.
export function enforce(team: Team, user: string, method: Method, a: any, p?: Profile) {
  const { managed, role } = team.membership(user)
  if (!managed) return
  const viewer = role === 'viewer'
  if (configure.has(method)) {
    if (viewer || a.profile?.id?.startsWith('team-') || a.id?.startsWith('team-')) deny()
    if (role !== 'admin' && (method === 'importProfiles' || (a.profile && !isFileEngine(a.profile.engine))))
      deny(tr('服务器连接由团队管理员统一分发。'))
  }
  if (
    viewer &&
    (viewerDenied.has(method) ||
      change.has(method) ||
      (['saveScript', 'deleteScript'].includes(method) && a.shared))
  )
    deny()
  if (
    method === 'teamAudit' ||
    method === 'teamAccount' ||
    method === 'teamRevoke' ||
    method === 'teamPublish'
  )
    team.admin(user)
  if (!p) return
  if (change.has(method) && p.env === 'prod')
    deny(tr('团队生产库只允许通过审批后的 SQL 写入，请使用查询编辑器。'))
  if (method === 'execute') {
    const statements = splitSql(a.sql, p.engine)
    if (viewer && statements.some((s) => !isRead(s))) deny()
    if (p.env === 'prod' && statements.some(requiresReview)) {
      team.reviews.authorize(user, p, a, team.revision(sourceId(p.id)))
    }
  }
}
