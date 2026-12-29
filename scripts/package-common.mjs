import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses'
import { listPackage } from '@electron/asar'
import { existsSync, createReadStream } from 'node:fs'
import { readFile, writeFile, mkdir, cp, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
export const electronVersion = JSON.parse(
  await readFile('node_modules/electron/package.json', 'utf8'),
).version
export const name = pkg.productName
export const version = pkg.version
export const target = resolve('release', version)
export const work = resolve('work')
export const guides = ['使用指南.md', '验收记录.md', 'Quickstart.md', 'macOS.md', '功能对照.md']
export const run = promisify(execFile)

export async function checksum(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export async function writeManifest() {
  const base = name + '-' + version + '-'
  const entries = []
  for (const suffix of [
    'windows-x64-setup.exe',
    'macos-arm64.pkg',
    'macos-x64.pkg',
    'web.zip',
    'source.zip',
  ]) {
    const file = base + suffix
    if (existsSync(join(target, file))) entries.push((await checksum(join(target, file))) + '  ' + file)
  }
  await writeFile(join(target, base + 'SHA256SUMS.txt'), entries.join('\n') + '\n')
}

export async function sealElectron(binary) {
  await flipFuses(binary, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  })
}
export async function prepareDesktop(stage, platform, arch) {
  const native = 'node_modules/@duckdb/node-bindings-' + platform + '-' + arch
  const nativeFiles = [
    'duckdb.node',
    platform === 'darwin' ? 'libduckdb.dylib' : 'duckdb.dll',
    'package.json',
    'LICENSE',
  ]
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
      // Read only the locked native archive when the build host differs from
      // the target. npm may filter out non-host optional packages even with --os.
      const { version, integrity } = lock.packages[native]
      const spec = native.slice('node_modules/'.length)
      const npm = process.env.npm_execpath
      const args = ['pack', spec + '@' + version, '--ignore-scripts', '--prefer-offline', '--silent']
      const { stdout } = await run(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args, {
        cwd: folder,
        windowsHide: true,
      })
      const archive = stdout.trim().split(/\r?\n/).at(-1)
      if (!/^duckdb-node-bindings-[a-z0-9.-]+\.tgz$/i.test(archive)) throw Error('Unexpected DuckDB archive')
      const bytes = await readFile(join(folder, archive))
      if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== integrity)
        throw Error('DuckDB archive integrity mismatch')
      await mkdir(join(folder, native), { recursive: true })
      await run(
        'tar',
        ['-xzf', archive, '-C', native, '--strip-components=1', ...nativeFiles.map((f) => 'package/' + f)],
        { cwd: folder, windowsHide: true },
      )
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
      'Electron and Chromium licenses accompany the desktop application.',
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
  for (const file of [
    'main.cjs',
    'preload.cjs',
    'child.cjs',
    'sail.png',
    ...(platform === 'win32' ? ['sail.ico'] : []),
    'ui',
  ])
    await cp(join('dist', file), join(input, file), { recursive: true })
  await copyBinding(binding, input)

  function verifyAsar(resources) {
    const items = listPackage(join(resources, 'app.asar')).map((s) => s.replaceAll('\\', '/'))
    const allowed = new Set([
      '/node_modules/@duckdb',
      '/' + native,
      ...nativeFiles.map((f) => '/' + native + '/' + f),
    ])
    if (
      !items.includes('/child.cjs') ||
      items.some((f) => f.includes('work/') || (f.includes('node_modules/') && !allowed.has(f))) ||
      nativeFiles.some((file) => !existsSync(join(resources, 'app.asar.unpacked', native, file)))
    )
      throw Error('Unexpected application bundle')
  }
  return {
    input,
    notices,
    bindings,
    native,
    nativeFiles,
    verifyAsar,
    installBinding: (dest) => copyBinding(binding, dest),
  }
}
