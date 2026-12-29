import {
  pkg,
  name,
  work,
  target,
  prepareDesktop,
  electronVersion,
  sealElectron,
  writeManifest,
} from './package-common.mjs'
import { packager } from '@electron/packager'
import { createWriteStream } from 'node:fs'
import { writeFile, mkdir, cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { resolve, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import yazl from 'yazl'

await mkdir(work, { recursive: true })
await mkdir(target, { recursive: true })
const stage = await mkdtemp(join(work, 'pack-'))
async function zip(dest, files) {
  const archive = new yazl.ZipFile()
  const done = pipeline(archive.outputStream, createWriteStream(dest))
  async function add(from, to) {
    const children = await readdir(from, { withFileTypes: true })
    for (const f of children) {
      const input = join(from, f.name),
        output = to + '/' + f.name
      if (f.isDirectory()) await add(input, output)
      else if (f.isFile()) archive.addFile(input, output, { compress: true })
    }
  }
  for (const [file, alias, isDir] of files) {
    if (isDir) await add(file, alias)
    else archive.addFile(file, alias)
  }
  archive.end()
  await done
  console.log('Archived', relative(target, dest))
}
try {
  const version = pkg.version,
    base = name + '-' + version
  const { bindings, notices, input, installBinding, verifyAsar } = await prepareDesktop(stage, 'win32', 'x64')
  const [appDir] = await packager({
    dir: input,
    name,
    out: target,
    appVersion: version,
    platform: 'win32',
    arch: 'x64',
    asar: { unpackDir: 'node_modules' },
    electronVersion,
    icon: resolve('dist/sail.ico'),
    overwrite: true,
    prune: false,
    win32metadata: { CompanyName: 'DBSail', ProductName: name, FileDescription: 'DBSail · 库帆' },
    ...(process.env.DBSAIL_ELECTRON_ZIPS
      ? { electronZipDir: resolve(process.env.DBSAIL_ELECTRON_ZIPS) }
      : {}),
  })
  const exe = join(appDir, name + '.exe')
  await sealElectron(exe)
  verifyAsar(join(appDir, 'resources'))
  await writeFile(join(appDir, 'THIRD_PARTY_NOTICES.txt'), notices)
  for (const file of ['使用指南.md', '验收记录.md', 'Quickstart.md', 'macOS.md'])
    await cp(join('docs', file), join(appDir, file))
  console.log('Desktop:', exe)
  if (!process.argv.includes('--unpacked')) {
    await zip(join(target, base + '-windows-x64.zip'), [[appDir, name, true]])
    const web = join(stage, 'web')
    await mkdir(web)
    for (const entry of ['web.cjs', 'child.cjs', 'ui'])
      await cp(join('dist', entry), join(web, entry), { recursive: true })
    await installBinding(web)
    for (const file of ['package.json', 'package-lock.json']) await cp(join(bindings, file), join(web, file))
    await writeFile(join(web, 'THIRD_PARTY_NOTICES.txt'), notices)
    await cp('scripts/team-users.mjs', join(web, 'team-users.mjs'))
    for (const name of ['团队部署.md', '使用指南.md', '验收记录.md', 'Quickstart.md', 'macOS.md'])
      await cp(join('docs', name), join(web, name))
    await zip(join(target, base + '-web.zip'), [[web, 'DBSail-Web', true]])
    const folders = ['assets', 'public', 'src', 'tests', 'scripts', 'docs']
    const files = [
      'package.json',
      'package-lock.json',
      'README.md',
      'vite.config.ts',
      'tsconfig.json',
      'index.html',
      '.gitignore',
      '.editorconfig',
      '.prettierrc.json',
    ]
    await zip(
      join(target, base + '-source.zip'),
      [...folders, ...files].map((file) => [file, 'DBSail/' + file, folders.includes(file)]),
    )
    await writeManifest()
  }
} finally {
  if (stage.startsWith(work + sep + 'pack-')) await rm(stage, { recursive: true, force: true })
}
