// Generate a new file without printing tokens or replacing existing accounts.
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const [path, ...names] = process.argv.slice(2)
if (
  !path ||
  !names.length ||
  new Set(names).size !== names.length ||
  names.some((name) => !/^[\p{L}\d_-]{1,40}$/u.test(name))
) {
  console.error(
    '用法  node team-users.mjs <新文件路径> <用户名> [用户名…]\n用户名须唯一，最多 40 个字母、汉字、数字、下划线或短横线。',
  )
  process.exitCode = 1
} else {
  const users = Object.fromEntries(names.map((name) => [name, randomBytes(32).toString('base64url')]))
  try {
    writeFileSync(resolve(path), JSON.stringify(users, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    console.log('已创建 ' + names.length + ' 个账号。请限制文件权限，并通过安全渠道单独发送个人密钥。')
  } catch (err) {
    console.error(err.code === 'EEXIST' ? '文件已存在，未覆盖。' : '创建用户文件失败，请检查路径和写入权限。')
    process.exitCode = 1
  }
}
