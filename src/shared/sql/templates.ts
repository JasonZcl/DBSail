import { tr } from '../i18n'
import { isNonSql, type SqlTemplate, type TemplateDraft } from '../model'

export const templateSize = 8192
export const templateCount = 100
export const triggerPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/
export function templateIssue(draft: TemplateDraft, others: SqlTemplate[]) {
  if (!draft.name.trim() || draft.name.length > 80) return tr('请输入模板名称，最多 80 个字符')
  if (!triggerPattern.test(draft.trigger))
    return tr('缩写需以英文字母开头，最多 32 位，仅限字母、数字和下划线')
  const prefix = draft.trigger.toLowerCase()
  if (['sel', 'ins', 'upd'].includes(prefix)) return tr('该缩写已用于内置模板')
  if (isNonSql(draft.engine)) return tr('请选择 SQL 数据库')
  if (!draft.sql.trim() || draft.sql.length > templateSize) return tr('请输入模板内容，最多 8192 个字符')
  if ((draft.sql.match(/[#$]\{/g)?.length ?? 0) > 64) return tr('每个模板最多支持 64 个占位符')
  if (
    others.some(
      (x) =>
        x.id !== draft.id &&
        x.trigger.toLowerCase() === prefix &&
        (!x.engine || !draft.engine || x.engine === draft.engine),
    )
  )
    return tr('此数据库范围内已有相同缩写')
  if (!draft.id && others.length >= templateCount) return tr('最多保存 100 个个人模板')
}
