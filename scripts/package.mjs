import { packager } from '@electron/packager'
import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses'
import { listPackage } from '@electron/asar'
import { existsSync, createWriteStream, createReadStream } from 'node:fs'
import { readFile, writeFile, mkdir, cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { resolve, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createHash } from 'node:crypto'
import yazl from 'yazl'

const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const electronVersion = JSON.parse(await readFile('node_modules/electron/package.json', 'utf8')).version
const target = resolve('release', pkg.version)
const work = resolve('work')
await mkdir(work, { recursive: true })
await mkdir(target, { recursive: true })
const stage = await mkdtemp(join(work, 'pack-'))
const name = pkg.productName
const hashes = []

async function collectLicenses() {
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
  const notices = [
    'DBSail — Third-party notices',
    'Electron and Chromium licenses accompany the Windows application.',
  ]
  const seen = new Set()
  for (const [folder, data] of Object.entries(lock.packages)) {
    if (!folder || data.dev || !existsSync(folder)) continue
    const mod = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'))
    const title = mod.name + '@' + mod.version
    if (seen.has(title)) continue
    seen.add(title)
    notices.push('\n----- ' + title + ' · ' + (mod.license || data.license || 'see package') + ' -----')
    notices.push('https://www.npmjs.com/package/' + mod.name)
    const files = (await readdir(folder)).filter((f) => /^(licen[cs]e|notice|copyright)(?:\.|$)/i.test(f))
    for (const file of files) notices.push(await readFile(join(folder, file), 'utf8'))
  }
  return notices.join('\n')
}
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
  const sha = createHash('sha256')
  for await (const chunk of createReadStream(dest)) sha.update(chunk)
  hashes.push(sha.digest('hex') + '  ' + relative(target, dest))
  console.log(hashes.at(-1))
}
try {
  const version = pkg.version,
    base = name + '-' + version
  const notices = await collectLicenses()
  const input = join(stage, 'app')
  await mkdir(input)
  await writeFile(
    join(input, 'package.json'),
    JSON.stringify({
      name: pkg.name,
      productName: name,
      version,
      main: 'main.cjs',
      author: pkg.author,
      description: pkg.description,
    }),
  )
  for (const file of ['main.cjs', 'preload.cjs', 'child.cjs', 'sail.png', 'sail.ico', 'ui'])
    await cp(join('dist', file), join(input, file), { recursive: true })
  const [appDir] = await packager({
    dir: input,
    name,
    out: target,
    appVersion: version,
    platform: 'win32',
    arch: 'x64',
    asar: true,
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
  await flipFuses(exe, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  })
  const items = listPackage(join(appDir, 'resources', 'app.asar')).map((s) => s.replaceAll('\\', '/'))
  if (!items.includes('/child.cjs') || items.some((f) => f.includes('work/') || f.includes('node_modules/')))
    throw Error('Unexpected application bundle')
  await writeFile(join(appDir, 'THIRD_PARTY_NOTICES.txt'), notices)
  for (const file of ['使用指南.md', '验收记录.md']) await cp(join('docs', file), join(appDir, file))
  console.log('Desktop:', exe)
  if (!process.argv.includes('--unpacked')) {
    await zip(join(target, base + '-windows-x64.zip'), [[appDir, name, true]])
    const web = join(stage, 'web')
    await mkdir(web)
    for (const entry of ['web.cjs', 'child.cjs', 'ui'])
      await cp(join('dist', entry), join(web, entry), { recursive: true })
    await writeFile(join(web, 'THIRD_PARTY_NOTICES.txt'), notices)
    await cp('scripts/team-users.mjs', join(web, 'team-users.mjs'))
    for (const name of ['团队部署.md', '使用指南.md', '验收记录.md'])
      await cp(join('docs', name), join(web, name))
    await zip(join(target, base + '-web.zip'), [[web, 'DBSail-Web', true]])
    const folders = ['assets', 'src', 'tests', 'scripts', 'docs']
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
    await writeFile(join(target, base + '-SHA256SUMS.txt'), hashes.join('\n') + '\n')
  }
} finally {
  if (stage.startsWith(work + sep + 'pack-')) await rm(stage, { recursive: true, force: true })
}
