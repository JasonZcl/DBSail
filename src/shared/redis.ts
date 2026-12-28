export const redisTypes = ['string', 'hash', 'list', 'set', 'zset', 'stream'] as const
export type RedisType = (typeof redisTypes)[number]
export interface RedisPart {
  text: string
  bytes: number
  binary?: boolean
  truncated?: boolean
}
export interface RedisKey {
  token?: string
  name: RedisPart
  type: string
  ttl: number
}
export interface RedisScan {
  keys: RedisKey[]
  next?: string
  total?: number
}
export interface RedisDetail {
  key: RedisKey
  labels: string[]
  rows: RedisPart[][]
  size?: number
  unit?: string
  next?: string
  notice?: string
}
export function validRedisDatabase(value: string) {
  return /^(?:0|[1-9]\d{0,9})$/.test(value) && Number(value) <= 2147483647
}
export function redisDuration(ms: number) {
  if (ms === -1) return '永久'
  if (ms === -2) return '已失效'
  if (ms < 1000) return '不足 1 秒'
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return sec + ' 秒'
  if (sec < 3600) return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒'
  if (sec < 86400) return Math.floor(sec / 3600) + ' 小时 ' + (Math.floor(sec / 60) % 60) + ' 分'
  return Math.floor(sec / 86400) + ' 天 ' + (Math.floor(sec / 3600) % 24) + ' 小时'
}
