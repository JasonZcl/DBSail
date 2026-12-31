// Offline handoff for the standard, unsigned desktop packages. It does not
// replace the Authenticode checks for the signed Windows distribution.
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopInstallers, name, target, version, verifyReleaseChecksums } from './package-common.mjs'

export async function prepareNotes(folder, changes) {
  const section = changes.replaceAll('\r\n', '\n').split(/^## /m)[1]
  if (!section?.startsWith(version + '\n') || !section.slice(version.length).trim())
    throw Error('Update the first CHANGELOG.md section for version ' + version)
  const checks = await verifyReleaseChecksums(folder, desktopInstallers)
  const systems = ['Windows x64', 'macOS 13 及以上 · Apple 芯片', 'macOS 13 及以上 · Intel']
  return [
    'DBSail 库帆 ' +
      version +
      ' 是一款中英文数据库工作台，支持 SQL 编辑、多库浏览、表格修改、数据比对和跨库传输。首次打开即可试用内置 SQLite 示例库。',
    '',
    '> **预发布版**　Windows 安装包没有发行者签名，Mac 安装包没有 Apple Developer ID 签名或公证。Mac 版本仅完成打包，未做验收。请先在测试环境试用。',
    '',
    '## 选择安装包',
    '',
    '在 Assets 中下载对应系统的安装包和同名的 `.sha256` 校验文件，放在同一目录并保留原文件名。',
    '',
    '| 系统 | 安装包 | SHA-256 校验文件 |',
    '| --- | --- | --- |',
    ...desktopInstallers.map((file, i) => '| ' + systems[i] + ' | `' + file + '` | `' + file + '.sha256` |'),
    '',
    '升级前请备份重要数据、保存脚本、结束事务并退出旧版。Windows 会沿用已登记的安装目录，Mac 将应用安装到 `/Applications/DBSail.app`。',
    '',
    '## 版本变化',
    '',
    section.slice(version.length).trim(),
    '',
    '## 使用提示',
    '',
    '- 桌面版点击左侧地球图标即可打开本机浏览器，默认共用已保存的连接。在“文件 → 管理浏览器工作区…”中可以合并旧连接或切换到独立模式。',
    '- PostgreSQL 可在同一数据源下展开多个库和架构。浏览其他库不会改变当前查询目标。',
    '- 表格支持页内查找、按值筛选、比较、转置和克隆。提交前可预览 SQL，遇到并发冲突可逐列核对。',
    '- 生产连接默认只读，需要写入时请先核对地址和目标名称。临时查询不自动保存工作区草稿或查询历史。',
    '- 如果系统阻止安装，请保留安全设置。反馈问题时可附上“关于 DBSail”里的环境信息和脱敏后的复现步骤。',
    '',
    '## 校验下载文件',
    '',
    '在下载目录执行对应系统的命令。校验失败时请勿安装。',
    '',
    '- Windows PowerShell 运行 `Get-FileHash -Algorithm SHA256 .\\' +
      desktopInstallers[0] +
      '`，将 Hash 与 `.sha256` 文件中的首列比对，忽略大小写。',
    '- Mac 终端运行 `shasum -a 256 -c ' +
      desktopInstallers[1] +
      '.sha256`，Intel 机型将 `arm64` 换成 `x64`。校验成功会显示 `OK`。',
    '',
    '本次发布的 SHA-256 值如下。',
    '',
    '```text',
    ...checks,
    '```',
    '',
  ].join('\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const body = await prepareNotes(target, await readFile('CHANGELOG.md', 'utf8'))
  const file = join(dirname(target), name + '-' + version + '.md')
  await writeFile(file, body, 'utf8')
  console.log('Local pre-release only · ' + name + ' v' + version)
  console.log('Copy the release description from', file)
  console.log(desktopInstallers.length * 2, 'verified attachments in', target)
}
