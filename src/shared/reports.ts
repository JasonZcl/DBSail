import type { Cell, Grid } from './model'
import type { ReportData } from './workspace'
import { binaryField } from './sql/results'

export function suggestedColumns(grid: Grid) {
  return grid.fields
    .flatMap((f, i) =>
      binaryField(f) ||
      /pass(word|wd)?|pwd|secret|token|cookie|session|authorization|api[_ -]?key|private[_ -]?key|credential|mobile|phone|email|address|identity|id[_ -]?card|密码|口令|私钥|密钥|令牌|证件|身份证|地址|邮箱|电话|手机|银行卡/i.test(
        f.name,
      )
        ? []
        : [i],
    )
    .slice(0, 60)
}
export function selectData(grid: Grid, columns: number[], limit: number) {
  const n = Math.min(500, Math.max(1, Math.floor(limit) || 1))
  return {
    fields: columns.map((i) => grid.fields[i].name),
    rows: grid.rows.slice(0, n).map((row) => columns.map((i) => row[i])),
    more: grid.more || n < grid.rows.length,
  }
}
export function numericCell(value: Cell) {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()))
  )
    return
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}
export function chartValues(data: ReportData) {
  const points: { label: string; value: number; display: string }[] = []
  for (const row of data.rows) {
    const n = numericCell(row[data.metric])
    if (n !== undefined)
      points.push({ label: String(row[data.label] ?? 'NULL'), value: n, display: String(row[data.metric]) })
    if (points.length >= 60) break
  }
  return points
}
