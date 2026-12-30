import { tr } from '../i18n'
import type { Table, Cell, RowDelta, Change } from '../model'
import { isBinary, isNumeric } from '../sql/statements'
import { decimalKey } from '../decimal'
export function matchPlan(left: Table, right: Table) {
  if (left.kind !== 'table' || right.kind !== 'table') throw new Error(tr('请选择两张有主键的表'))
  const keys = left.columns.filter((c) => c.pk).map((c) => c.name)
  const rightKeys = right.columns.filter((c) => c.pk)
  if (!keys.length || keys.length !== rightKeys.length || rightKeys.some((c) => !keys.includes(c.name)))
    throw new Error(tr('两张表需要具有同名的主键，支持联合主键。'))
  const origin = new Map(left.columns.map((c) => [c.name, c]))
  const columns = right.columns.filter((c) => !isBinary(c.type))
  const common = columns.filter((c) => {
    const from = origin.get(c.name)
    return from && !isBinary(from.type) && (c.pk || (!from.generated && !c.generated))
  })
  const fields = common.map((c) => c.name)
  if (keys.some((k) => !fields.includes(k))) throw new Error(tr('暂不支持二进制主键'))
  if (rightKeys.some((c) => isNumeric(c.type) !== isNumeric(origin.get(c.name)!.type)))
    throw new Error(tr('主键类型不匹配，请确认两侧均为数字或均为文本。'))
  const numeric = common.map((c) => isNumeric(c.type) && isNumeric(origin.get(c.name)!.type))
  const indices = fields.map((key) => columns.findIndex((c) => c.name === key))
  const keyIndices = keys.map((name) => fields.indexOf(name))
  const positions = right.columns.map((c) => columns.findIndex((v) => v.name === c.name))
  const required = right.columns.filter(
    (c) => !c.nullable && c.default === null && !c.auto && !c.generated && !fields.includes(c.name),
  )
  const insertIssue = rightKeys.some((c) => c.generated)
    ? tr('目标主键由数据库自动生成，不能复制源主键。')
    : required.length
      ? tr('目标缺少必填字段的来源值 · ') + required.map((c) => c.name).join('、')
      : undefined
  const same = (i: number, x: Cell, y: Cell) =>
    x === y ||
    (x !== null &&
      y !== null &&
      (numeric[i] ? (decimalKey(x) ?? String(x)) === (decimalKey(y) ?? String(y)) : String(x) === String(y)))
  const primary = (row: Cell[]) => keyIndices.map((i) => row[i])
  const key = (row: Cell[]) =>
    JSON.stringify(
      keyIndices.map((i) => {
        const v = row[i]
        if (v === null || v === undefined) throw new Error(tr('存在为空的主键，无法可靠比对。'))
        return numeric[i] ? (decimalKey(v) ?? 'text:' + String(v)) : String(v)
      }),
    )
  return {
    keys,
    fields,
    columns: columns.map((c) => c.name),
    insertIssue,
    key,
    primary,
    project: (target: Cell[]) => indices.map((i) => target[i]),
    original: (target: Cell[]) => positions.map((i) => (i < 0 ? tr('⟨未比对二进制字段⟩') : target[i])),
    insert: (row: Cell[]) => Object.fromEntries(fields.map((c, i) => [c, row[i]])),
    changes: (a: Cell[], b: Cell[]) =>
      Object.fromEntries(
        fields.flatMap((name, i) => (common[i].pk || same(i, a[i], b[i]) ? [] : [[name, a[i]]])),
      ),
  }
}
export function asChange(diff: RowDelta): Change {
  if (diff.action === 'onlyTarget') throw new Error(tr('目标独有的记录仅供查看'))
  return { action: diff.action, values: diff.values, original: diff.original }
}
