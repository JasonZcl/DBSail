import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses'
import { listPackage } from '@electron/asar'
import { downloadArtifact } from '@electron/get'
import { existsSync, createReadStream } from 'node:fs'
import { readFile, writeFile, mkdir, cp, readdir, lstat, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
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
export const extras = resolve('release', 'extras', version)
export const desktopInstallers = ['windows-x64-setup.exe', 'macos-arm64.pkg', 'macos-x64.pkg'].map(
  (suffix) => name + '-' + version + '-' + suffix,
)
export const work = resolve('work')
export const guides = [
  '使用指南.md',
  '浏览器工作区.md',
  '验收记录.md',
  'Quickstart.md',
  'macOS.md',
  '功能对照.md',
]
export const run = promisify(execFile)

export async function checksum(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

// Use the checksums shipped with the installed Electron npm dependency.
// @electron/get would otherwise make a fresh network request for SHASUMS
// even when the exact runtime is already in its local cache.
export async function electronArchive(platform, arch) {
  const file = `electron-v${electronVersion}-${platform}-${arch}.zip`
  const checksums = JSON.parse(await readFile('node_modules/electron/checksums.json', 'utf8'))
  if (!/^[a-f0-9]{64}$/.test(checksums[file] ?? '')) throw Error('Unknown Electron archive · ' + file)
  const cached = join(work, 'tools', file)
  const path = process.env.DBSAIL_ELECTRON_ZIPS
    ? resolve(process.env.DBSAIL_ELECTRON_ZIPS, file)
    : existsSync(cached)
      ? cached
      : await downloadArtifact({
          version: electronVersion,
          artifactName: 'electron',
          platform,
          arch,
          checksums,
        })
  if ((await checksum(path)) !== checksums[file]) throw Error('Electron archive integrity mismatch · ' + file)
  return path
}

// One sha256sum-compatible line, relative to the user's download directory.
async function checksumLine(file) {
  const info = await lstat(file)
  if (!info.isFile() || !info.size) throw Error('Missing or empty release file: ' + basename(file))
  return (await checksum(file)) + '  ' + basename(file)
}

// Only refresh the checksum of the artifact this build produced.
export async function writeChecksum(file) {
  const line = await checksumLine(file)
  const output = file + '.sha256'
  const temp = output + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, line + '\n', { flag: 'wx' })
    await rename(temp, output)
  } finally {
    await rm(temp, { force: true })
  }
  return line
}

// Never regenerate checksums while verifying a release. A missing or stale
// checksum must be visible even when the other platforms still match.
export async function verifyReleaseChecksums(folder, files) {
  if (!(await lstat(folder)).isDirectory()) throw Error('Expected a release directory: ' + folder)
  const expected = files.flatMap((file) => [file, file + '.sha256'])
  const entries = await readdir(folder, { withFileTypes: true })
  if (entries.length !== expected.length || entries.some((e) => !e.isFile() || !expected.includes(e.name)))
    throw Error('Expected only these release files in ' + folder + ': ' + expected.join(', '))
  const lines = []
  for (const file of files) {
    const path = join(folder, file)
    const line = await checksumLine(path)
    const saved = await readFile(path + '.sha256', 'utf8')
    if (saved !== line + '\n' && saved !== line + '\r\n') throw Error('SHA-256 mismatch: ' + file + '.sha256')
    lines.push(line)
  }
  return lines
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
// Only generated renderer assets, the runtime entry points and DuckDB's
// selected native binding belong in an installer. In particular, files copied
// through Vite's public directory must not smuggle a workspace into a release.
export function validateDesktopEntries(items, platform, native, nativeFiles) {
  const required = [
    '/child.cjs',
    '/main.cjs',
    '/preload.cjs',
    '/package.json',
    '/sail.png',
    ...(platform === 'win32' ? ['/sail.ico'] : []),
    '/ui/index.html',
    '/ui/assets/appearance.js',
    ...nativeFiles.map((f) => '/' + native + '/' + f),
  ]
  const allowed = new Set([
    ...required,
    '/ui',
    '/ui/assets',
    '/node_modules',
    '/node_modules/@duckdb',
    '/' + native,
  ])
  const index = new Set(items)
  const missing = required.find((f) => !index.has(f))
  if (missing) throw Error('Missing required application file: ' + missing)
  const unexpected = items.find(
    (f) => !allowed.has(f) && !/^\/ui\/assets\/[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]{8}\.(?:css|js|svg)$/.test(f),
  )
  if (unexpected) throw Error('Unexpected application file: ' + unexpected)
  if (
    !items.some((f) => f.startsWith('/ui/assets/index-') && f.endsWith('.js')) ||
    !items.some((f) => f.startsWith('/ui/assets/index-') && f.endsWith('.css'))
  )
    throw Error('Missing renderer code or styles')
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
      // Windows ships npm.cmd, which cannot be spawned with execFile.
      // Direct node invocations have no npm_execpath. Use the bundled CLI.
      const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
      const npm =
        process.env.npm_execpath ||
        (process.platform === 'win32' && existsSync(bundled) ? bundled : undefined)
      if (!npm && process.platform === 'win32')
        throw Error('Run npm run package:mac so npm_execpath is available.')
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
    validateDesktopEntries(items, platform, native, nativeFiles)
    if (nativeFiles.some((file) => !existsSync(join(resources, 'app.asar.unpacked', native, file))))
      throw Error('Missing unpacked database driver')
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
