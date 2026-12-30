import type { Engine } from '../model'
import { splitSql } from './statements'

// Best effort for common account administration statements. A temporary
// query is the explicit option for arbitrary secrets, values and comments.
export function containsCredentials(sql: string, engine: Engine) {
  if (!sql) return false
  if (
    /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|mssql):\/\/[^@\s/:]{0,512}:[^@\s/]{1,4096}@/i.test(
      sql,
    )
  )
    return true
  if (!/\b(?:PASSWORD|IDENTIFIED|CREDENTIAL|SECRET|MASTER_PASSWORD|SOURCE_PASSWORD)\b/i.test(sql))
    return false
  return splitSql(sql, engine).some(({ words }) => {
    const command = words[0]
    if (command === 'SET') return words.includes('PASSWORD')
    if (command === 'CHANGE') return words.includes('MASTER_PASSWORD') || words.includes('SOURCE_PASSWORD')
    if (command === 'GRANT') return words.includes('IDENTIFIED')
    if (command !== 'CREATE' && command !== 'ALTER') return false
    const kind = words
      .slice(1, 6)
      .find(
        (word) =>
          !['OR', 'REPLACE', 'TEMPORARY', 'PERSISTENT', 'DATABASE', 'SCOPED', 'PUBLIC', 'PRIVATE'].includes(
            word,
          ),
      )
    if (!kind) return false
    if (kind === 'CREDENTIAL' || kind === 'SECRET') return true
    return (
      ['USER', 'ROLE', 'LOGIN', 'LINK', 'SERVER'].includes(kind) &&
      (words.includes('PASSWORD') || words.includes('IDENTIFIED') || words.includes('SECRET'))
    )
  })
}
