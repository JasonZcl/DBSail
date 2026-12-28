import { packager } from '@electron/packager'
import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses'
import { listPackage } from '@electron/asar'
import { existsSync, createWriteStream, createReadStream } from 'node:fs'
import { readFile, writeFile, mkdir, cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { resolve, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import yazl from 'yazl'

const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
const electronVersion = JSON.parse(await readFile('node_modules/electron/package.json', 'utf8')).version
const target = resolve('release', pkg.version)
const work = resolve('work')
await mkdir(work, { recursive: true })
await mkdir(target, { recursive: true })
const stage = await mkdtemp(join(work, 'pack-'))
const name = pkg.productName
const hashes = []
const native = 'node_modules/@duckdb/node-bindings-win32-x64'
const nativeFiles = ['duckdb.node', 'duckdb.dll', 'package.json', 'LICENSE']

// The JS driver is bundled, but the N-API library must be next to its DLL.
// Keep just the native packages in the Web lockfile so a non-Windows server
// can install the right one without downloading the entire build toolchain.
async function stageBindings(folder) {
  const { optionalDependencies } = lock.packages['node_modules/@duckdb/node-bindings']
  const config = { name: pkg.name + '-web', version: pkg.version, private: true, optionalDependencies }
  const packages = { '': config }
  for (const name of Object.keys(optionalDependencies)) {
    const path = 'node_modules/' + name
    packages[path] = lock.packages[path]
  }
  await mkdir(folder)
  await writeFile(join(folder, 'package.json'), JSON.stringify(config, null, 2))
  await writeFile(
    join(folder, 'package-lock.json'),
    JSON.stringify(
      {
        name: config.name,
        version: config.version,
        lockfileVersion: lock.lockfileVersion,
        packages,
      },
      null,
      2,
    ),
  )
  if (!existsSync(native)) {
    // Cross-building on another OS. npm verifies integrity against the project lock.
    const args = [
      'ci',
      '--os=win32',
      '--cpu=x64',
      '--include=optional',
      '--ignore-scripts',
      '--no-fund',
      '--no-audit',
    ]
    const npm = process.env.npm_execpath
    await promisify(execFile)(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args, { cwd: folder })
  }
  const source = existsSync(native) ? native : join(folder, native)
  const installed = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
  if (installed.version !== lock.packages[native].version || 'node_modules/' + installed.name !== native)
    throw new Error('DuckDB binding does not match package-lock.json')
  return source
}
async function copyBinding(source, dest) {
  await mkdir(join(dest, native), { recursive: true })
  for (const file of nativeFiles) await cp(join(source, file), join(dest, native, file))
}

async function collectLicenses(binding) {
  const notices = [
    'DBSail — Third-party notices',
    'Electron and Chromium licenses accompany the Windows application.',
  ]
  const seen = new Set()
  for (const [path, data] of Object.entries(lock.packages)) {
    if (path.startsWith('node_modules/@duckdb/node-bindings-') && path !== native) continue
    const folder = path === native ? binding : path
    if (!folder || data.dev || !existsSync(folder)) continue
    const mod = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'))
    const title = mod.name + '@' + mod.version
    if (seen.has(title)) continue
    seen.add(title)
    notices.push('\n----- ' + title + ' · ' + (mod.license || data.license || 'see package') + ' -----')
    notices.push('https://www.npmjs.com/package/' + mod.name)
    const files = (await readdir(folder)).filter((f) =>
      /^(licen[cs]e|notice|copyright|third_party_licenses)(?:\.|$)/i.test(f),
    )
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
  const bindings = join(stage, 'bindings')
  const binding = await stageBindings(bindings)
  const notices = await collectLicenses(binding)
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
  await copyBinding(binding, input)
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
  const allowed = new Set([
    '/node_modules/@duckdb',
    '/' + native,
    ...nativeFiles.map((f) => '/' + native + '/' + f),
  ])
  if (
    !items.includes('/child.cjs') ||
    items.some((f) => f.includes('work/') || (f.includes('node_modules/') && !allowed.has(f))) ||
    nativeFiles.some((file) => !existsSync(join(appDir, 'resources', 'app.asar.unpacked', native, file)))
  )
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
    await copyBinding(binding, web)
    for (const file of ['package.json', 'package-lock.json']) await cp(join(bindings, file), join(web, file))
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
