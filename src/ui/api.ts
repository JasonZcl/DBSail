import { sourceId } from '../shared/connections/connectionScope'
import { tr } from '../shared/i18n'
import { language } from '../shared/i18n'
import type { Method, Native, Output, Params, ResponsePacket, SavedFile, Profile } from '../shared/model'

declare global {
  interface Window {
    dbsail?: Native
  }
}
export const native = window.dbsail
const tokenKey = 'dbsail.access'
// In memory only. Duplicating a browser tab must not copy a transaction.
const transactions = new Map<string, string>()
const versions = new Map<string, string>()
export const sourceVersion = (id: string) => versions.get(id)
export function replaceVersions(next: Record<string, string>, resetSession = false) {
  if (resetSession) transactions.clear()
  versions.clear()
  for (const [id, value] of Object.entries(next)) versions.set(id, value)
}
function requestVersions(payload: unknown) {
  if (!payload || typeof payload !== 'object') return
  const args = payload as { id?: string; profile?: Profile; source?: unknown; target?: unknown }
  const entries = new Map<string, string>()
  for (const value of [args.id, args.profile?.id, args.source, args.target]) {
    if (typeof value !== 'string') continue
    const id = sourceId(value)
    const version = versions.get(id)
    if (version) entries.set(id, version)
  }
  return entries.size ? Object.fromEntries(entries) : undefined
}
export const shareCode = !native && location.hash.startsWith('#share=') ? location.hash.slice(7) : undefined
if (!native && !location.hash.startsWith('#share=') && location.hash.length > 1) {
  sessionStorage.setItem(tokenKey, location.hash.slice(1))
  history.replaceState({}, '', location.pathname + location.search)
}
export async function readShared(token: string): Promise<import('../shared/workspace').SharedView> {
  const key = sessionStorage.getItem(tokenKey)
  const res = await fetch('/shared', {
    method: 'POST',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: {
      'Content-Type': 'application/json',
      'X-DBSail-Language': language(),
      ...(key ? { Authorization: 'Bearer ' + key } : {}),
    },
    body: JSON.stringify({ token }),
  })
  const packet = (await res.json()) as ResponsePacket
  if (!packet.ok)
    throw new RequestError(packet.error ?? tr('分享已撤销或过期。'), res.status === 401 ? 'AUTH' : undefined)
  return packet.data as import('../shared/workspace').SharedView
}
export const setToken = (s: string) => sessionStorage.setItem(tokenKey, s.trim())
export class RequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly connection?: string,
    readonly resume?: string,
    readonly changeIndex?: number,
  ) {
    super(message)
  }
}
async function webRequest(method: string, payload?: unknown, signal?: AbortSignal): Promise<ResponsePacket> {
  const token = sessionStorage.getItem(tokenKey)
  if (!token) throw new RequestError(tr('请使用服务端生成的链接或输入访问密钥'), 'AUTH_REQUIRED')
  let res: Response
  try {
    res = await fetch('/api', {
      method: 'POST',
      headers: {
        'X-DBSail-Language': language(),
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({
        method,
        payload,
        versions: requestVersions(payload),
        transactions: Object.fromEntries(transactions),
      }),
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal,
    })
  } catch {
    throw new RequestError(tr('无法连接到 DBSail 服务，请检查服务是否仍在运行'))
  }
  if (res.status === 401) {
    sessionStorage.removeItem(tokenKey)
    throw new RequestError(tr('访问密钥不正确或已失效'), 'AUTH')
  }
  const packet = (await res.json()) as ResponsePacket
  if (packet.ok && packet.connection) {
    if (method === 'remove') versions.delete(packet.connection)
    if (['remove', 'disconnect', 'save'].includes(method))
      for (const key of transactions.keys()) if (sourceId(key) === packet.connection) transactions.delete(key)
    if (packet.ticket) transactions.set(packet.connection, packet.ticket)
    else transactions.delete(packet.connection)
  }
  return packet
}
function changePayload(args: Params<'apply'>) {
  return { ...args, changes: args.changes.map((c) => ({ ...c, values: Object.entries(c.values) })) }
}
export async function call<M extends Method>(
  method: M,
  ...args: undefined extends Params<M> ? [] | [undefined] : [Params<M>]
): Promise<Output<M>> {
  // Use pairs over both bridges so even reserved JS property names arrive intact.
  const payload = method === 'apply' ? changePayload(args[0] as Params<'apply'>) : args[0]
  const packet = native
    ? await native.request(method, payload, language(), requestVersions(payload))
    : await webRequest(method, payload)
  if (!packet.ok)
    throw new RequestError(
      packet.error || tr('操作失败'),
      packet.code,
      packet.connection,
      packet.resume,
      packet.changeIndex,
    )
  if (packet.versions) {
    if (method === 'init') versions.clear()
    for (const [id, value] of Object.entries(packet.versions)) versions.set(id, value)
  }
  return packet.data as Output<M>
}
export async function logout() {
  try {
    await webRequest('logout', undefined, AbortSignal.timeout(8000))
  } catch {
    // A closed or unreachable server must not keep this tab signed in.
  } finally {
    sessionStorage.removeItem(tokenKey)
    location.reload()
  }
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
export function download(data: string | Uint8Array, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([typeof data === 'string' ? data : new Uint8Array(data)], { type: mime })
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.download = filename.replace(/[\\/:*?"<>|]/g, '_')
  a.href = href
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(href), 30000)
}
export function uploadBackup(
  profile: Profile,
  file: File,
  progress: (p: number) => void,
  signal: AbortSignal,
) {
  return new Promise<Profile>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const token = sessionStorage.getItem(tokenKey)
    if (!token) return reject(new RequestError(tr('请重新登录'), 'AUTH'))
    xhr.open('POST', '/restore')
    xhr.setRequestHeader('X-DBSail-Language', language())
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.setRequestHeader('Authorization', 'Bearer ' + token)
    xhr.setRequestHeader('X-DBSail-Profile', encodeURIComponent(JSON.stringify(profile)))
    xhr.responseType = 'json'
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) progress(Math.min(100, Math.floor((100 * e.loaded) / e.total)))
    }
    xhr.upload.onload = () => progress(100)
    xhr.onload = () => {
      const result = xhr.response as ResponsePacket | undefined
      if (result?.ok) {
        for (const [id, value] of Object.entries(result.versions ?? {})) versions.set(id, value)
        resolve(result.data as Profile)
      } else
        reject(
          new RequestError(result?.error || tr('无法恢复数据库，请检查工作区连接和文件大小。'), result?.code),
        )
    }
    xhr.onerror = () => reject(new RequestError(tr('备份上传中断，请检查网络后重试。')))
    xhr.onabort = () => reject(new RequestError(tr('已取消上传')))
    const stop = () => xhr.abort()
    signal.addEventListener('abort', stop, { once: true })
    xhr.onloadend = () => signal.removeEventListener('abort', stop)
    xhr.send(file)
  })
}
export function saveGenerated(file: SavedFile, unit = tr('行')) {
  if (file.token) {
    const anchor = document.createElement('a')
    anchor.href = '/download/' + encodeURIComponent(file.token)
    anchor.download = file.name
    anchor.referrerPolicy = 'no-referrer'
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  }
  const size =
    file.bytes >= 1024 * 1024
      ? (file.bytes / 1024 / 1024).toFixed(1) + ' MB'
      : Math.ceil(file.bytes / 1024) + ' KB'
  return (
    (file.token ? tr('已开始下载 ') : tr('已保存 ')) +
    file.name +
    ' · ' +
    size +
    (file.rows ? ' · ' + file.rows.toLocaleString() + ' ' + unit : '')
  )
}
export function readFile(accept: string) {
  return new Promise<File | undefined>((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.onchange = () => resolve(input.files?.[0])
    input.oncancel = () => resolve(undefined)
    input.click()
  })
}
export function safeParse<T>(key: string, fallback: T): T {
  try {
    const s = localStorage.getItem(key)
    return s ? JSON.parse(s) : fallback
  } catch {
    return fallback
  }
}
export const prettyMs = (ms: number) =>
  ms < 1000 ? Math.round(ms * 10) / 10 + ' ms' : (ms / 1000).toFixed(2) + ' s'
export const uid = () => crypto.randomUUID() as string
export const isMac = navigator.platform.includes('Mac')
