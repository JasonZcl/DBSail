import type { Cell, Profile } from './model'

export type ReportChart = 'table' | 'bar' | 'line' | 'metric'
export interface ReportData {
  title: string
  note: string
  chart: ReportChart
  label: number
  metric: number
  fields: string[]
  rows: Cell[][]
  more: boolean
}
export interface Report extends ReportData {
  id: string
  updated: number
}
export interface SharedItem {
  id: string
  title: string
  created: number
  expires: number
  membersOnly: boolean
  rows: number
}
export interface SharedView {
  data: ReportData
  created: number
  expires: number
}
export interface Reports {
  reports: Report[]
  shares: SharedItem[]
}

export const roles = ['admin', 'reviewer', 'member', 'viewer'] as const
export type TeamRole = (typeof roles)[number]
export interface Membership {
  role: TeamRole
  managed: boolean
}
export interface Member {
  name: string
  role: TeamRole
  enabled: boolean
  kind: 'file' | 'generated' | 'identity'
  protected: boolean
}
export interface PublishedSource {
  id: string
  profile: Profile
  audience: string[]
  useLogin: boolean
  owner: string
  source: string
  updated: number
}
export const reviewStates = ['pending', 'approved', 'denied', 'used', 'expired', 'cancelled'] as const
export type ReviewState = (typeof reviewStates)[number]
export interface Approval {
  id: string
  requester: string
  reviewer?: string
  target: string
  sql: string
  parameters: string[]
  created: number
  expires: number
  state: ReviewState
  comment: string
  decided?: number
}
export interface TeamOverview {
  membership: Membership
  members: Member[]
  sources: PublishedSource[]
  approvals: Approval[]
}
export interface AuditItem {
  sequence: number
  time: number
  actor: string
  action: string
  target: string
  summary: string
  status: 'ok' | 'error' | 'blocked' | 'pending'
  duration: number
  count: number
  fingerprint?: string
}
export type AccountUpdate =
  | { action: 'create'; name: string; role: TeamRole }
  | { action: 'role'; name: string; role: TeamRole }
  | { action: 'rotate'; name: string }
  | { action: 'enable' | 'disable'; name: string }
export interface WorkspaceRequests {
  reports: [undefined, Reports]
  saveReport: [{ id?: string; updated?: number; data: ReportData }, Report]
  removeReport: [{ id: string; updated: number }, void]
  shareReport: [
    { minutes: number; membersOnly: boolean; data: ReportData },
    { token: string; expires: number },
  ]
  revokeShare: [{ id: string }, void]
  teamOverview: [undefined, TeamOverview]
  teamAccount: [AccountUpdate, { key?: string }]
  teamPublish: [{ source: string; audience: string[]; useLogin: boolean; updated?: number }, void]
  teamRevoke: [{ id: string; updated: number }, void]
  teamReview: [{ id: string; action: 'approve' | 'deny' | 'cancel'; comment: string }, void]
  teamAudit: [{ before?: number; actor?: string; search?: string; status?: AuditItem['status'] }, AuditItem[]]
}
