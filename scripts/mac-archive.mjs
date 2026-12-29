// Build a developer .app from the official Electron distribution. The Mac
// framework symlinks must survive even when the host cannot create symlinks.
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { chmod, cp, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, posix, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { createPackageWithOptions, getRawHeader } from '@electron/asar'
import { downloadArtifact } from '@electron/get'
import plist from 'plist'
import yauzl from 'yauzl'
import yazl from 'yazl'
import {
  electronVersion,
  name,
  version,
  sealElectron,
  run,
  checksum,
  work,
  guides,
} from './package-common.mjs'

// Stored (uncompressed) ZIP entries can be fd-slicer streams whose
// async iterator does not release a final short read on Node 24.
export function readEntry(stream) {
  return new Promise((resolve, reject) => {
    const chunks = []
    stream
      .on('data', (data) => chunks.push(data))
      .once('end', () => resolve(Buffer.concat(chunks)))
      .once('error', reject)
  })
}

const bundleId = 'com.dbsail.workbench'
const mac = process.platform === 'darwin'
const toolCache = join(work, 'tools')
let signTool = process.env.DBSAIL_RCODESIGN
async function signer() {
  if (signTool) return signTool
  if (process.platform === 'win32') {
    const cached = join(toolCache, 'apple-codesign-0.29.0', 'rcodesign.exe')
    if (
      existsSync(cached) &&
      (await checksum(cached)) === '4763d9e8a66a01a5cff91ad77071ec8a7032f2ebd103ba78fccddab397bb5dea'
    ) {
      return (signTool = cached)
    }
  }
  throw Error('Cross-building for macOS requires DBSAIL_RCODESIGN pointing to rcodesign.')
}
const framework = 'Frameworks/Electron Framework.framework/Versions/A/Electron Framework'

async function runtime(arch) {
  const archive = 'electron-v' + electronVersion + '-darwin-' + arch + '.zip'
  const file = process.env.DBSAIL_ELECTRON_ZIPS
    ? resolve(process.env.DBSAIL_ELECTRON_ZIPS, archive)
    : existsSync(join(toolCache, archive))
      ? join(toolCache, archive)
      : await downloadArtifact({
          version: electronVersion,
          artifactName: 'electron',
          platform: 'darwin',
          arch,
        })
  const checks = JSON.parse(await readFile('node_modules/electron/checksums.json', 'utf8'))
  if ((await checksum(file)) !== checks[archive]) throw Error('Electron archive integrity mismatch · ' + arch)
  return file
}

export async function readArchive(file, visit) {
  const zip = await promisify(yauzl.open)(file, { lazyEntries: true, autoClose: false })
  const open = promisify(zip.openReadStream.bind(zip))
  try {
    await new Promise((done, reject) => {
      zip.on('error', reject)
      zip.on('end', done)
      zip.on('entry', (entry) => {
        Promise.resolve(visit(entry, () => open(entry))).then(() => zip.readEntry(), reject)
      })
      zip.readEntry()
    })
  } finally {
    zip.close()
  }
}
async function unpackRuntime(arch, folder) {
  const links = new Map()
  const executables = new Set()
  await readArchive(await runtime(arch), async (entry, open) => {
    const key = entry.fileName
    // The empty .lproj directories tell macOS which localizations the app supports.
    const locale = /^Electron\.app\/Contents\/Resources\/[a-zA-Z0-9_-]+\.lproj\/$/.test(key)
    if ((key.endsWith('/') && !locale) || key.endsWith('/default_app.asar')) return
    if (
      !key.startsWith('Electron.app/Contents/') &&
      !['LICENSE', 'LICENSES.chromium.html', 'version'].includes(key)
    )
      throw Error('Unexpected Electron entry ' + key)
    if (key === 'version') return
    const relative = key.startsWith('Electron.app/')
      ? key
          .replace(/^Electron\.app\//, name + '.app/')
          .replaceAll('Electron Helper', name + ' Helper')
          .replace('Contents/MacOS/Electron', 'Contents/MacOS/' + name)
      : name + '.app/Contents/Resources/' + key
    const file = resolve(folder, relative)
    if (!file.startsWith(folder + sep)) throw Error('Invalid output path')
    if (locale) {
      await mkdir(file, { recursive: true })
      return
    }
    const attributes = entry.externalFileAttributes >>> 16
    if ((attributes & 0o170000) === 0o120000) {
      const link = (await readEntry(await open())).toString()
      if (
        posix.isAbsolute(link) ||
        !posix
          .normalize(posix.join(posix.dirname(relative), link))
          .startsWith(name + '.app/Contents/Frameworks/')
      )
        throw Error('Invalid framework link')
      links.set(relative, link)
      return
    }
    const executable = !!(attributes & 0o111)
    if (executable) executables.add(file)
    await mkdir(dirname(file), { recursive: true })
    await pipeline(await open(), createWriteStream(file, { flags: 'wx', mode: executable ? 0o755 : 0o644 }))
  })
  if (mac) for (const [file, target] of links) await symlink(target, join(folder, file))
  return { links, executables }
}

async function updatePlist(contents, identifier, display, integrity) {
  const file = join(contents, 'Info.plist')
  const metadata = plist.parse(await readFile(file, 'utf8'))
  Object.assign(metadata, {
    CFBundleExecutable: display,
    CFBundleIdentifier: identifier,
    CFBundleName: display,
    CFBundleDisplayName: display,
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
  })
  if (integrity) {
    metadata.ElectronAsarIntegrity = { 'Resources/app.asar': integrity }
    metadata.NSRequiresAquaSystemAppearance = false
    metadata.LSApplicationCategoryType = 'public.app-category.developer-tools'
    metadata.CFBundleIconFile = 'electron.icns'
    // DBSail requests no camera, location, microphone or Bluetooth access.
    for (const key of Object.keys(metadata)) if (key.endsWith('UsageDescription')) delete metadata[key]
  }
  await writeFile(file, plist.build(metadata))
  return { file, identifier, binary: resolve(contents, 'MacOS', display) }
}

async function signBinary(binary, identifier, metadata) {
  if (mac) {
    await chmod(binary, 0o755)
    await run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', binary])
    return
  }
  // Cross builds ad-hoc sign the modified Mach-O images, equivalent to the
  // local developer runtime. Release signing and notarization require macOS.
  await run(
    await signer(),
    [
      'sign',
      '--digest',
      'sha256',
      '--binary-identifier',
      identifier,
      ...(metadata ? ['--info-plist-file', metadata] : []),
      binary,
    ],
    { windowsHide: true },
  )
}

// Same v1 sorted integrity tuple as Electron Packager. Each archive targets
// exactly one architecture. The signature is applied only after sealing.
async function sealFramework(path, integrity) {
  await sealElectron(path)
  const bytes = await readFile(path)
  const marker = Buffer.from('AGbevlPCksUGKNL8TSn7wGmJEuJsXb2A')
  const i = bytes.indexOf(marker)
  if (i < 0 || i !== bytes.lastIndexOf(marker) || i + marker.length + 34 > bytes.length)
    throw Error('Unknown Electron integrity format')
  const digest = createHash('sha256')
    .update('Resources/app.asar')
    .update(integrity.algorithm)
    .update(integrity.hash)
    .digest()
  Buffer.concat([Buffer.from([1, 1]), digest]).copy(bytes, i + marker.length)
  await writeFile(path, bytes)
}

async function archiveFolder(folder, zipPath, { links, executables }) {
  const zip = new yazl.ZipFile()
  const finished = pipeline(zip.outputStream, createWriteStream(zipPath))
  async function add(relative) {
    const children = await readdir(join(folder, relative), { withFileTypes: true })
    if (!children.length && relative.endsWith('.lproj')) zip.addEmptyDirectory(relative, { mode: 0o40755 })
    for (const item of children) {
      const key = posix.join(relative, item.name)
      const file = join(folder, key)
      if (item.isDirectory()) await add(key)
      else if (item.isFile()) {
        const executable = executables.has(file) || (mac && !!((await stat(file)).mode & 0o111))
        zip.addFile(file, key, { mode: executable ? 0o100755 : 0o100644 })
      }
    }
  }
  await add('')
  for (const [file, target] of links)
    zip.addBuffer(Buffer.from(target), file, { mode: 0o120777, compress: false })
  zip.end()
  await finished
}

export async function createMacArchive(stage, arch, prepared, destination) {
  const folder = resolve(stage, 'bundle')
  const app = join(folder, name + '.app')
  const contents = join(app, 'Contents')
  const resources = join(contents, 'Resources')
  const { input, notices, native, verifyAsar } = prepared
  const runtimeFiles = await unpackRuntime(arch, folder)
  const binaries = ['libduckdb.dylib', 'duckdb.node']
  for (const binary of binaries) {
    await signBinary(join(input, native, binary), bundleId + '.' + binary)
    runtimeFiles.executables.add(join(resources, 'app.asar.unpacked', native, binary))
  }
  await cp('dist/sail.icns', join(resources, 'electron.icns'))
  const asar = join(resources, 'app.asar')
  await createPackageWithOptions(input, asar, { unpackDir: 'node_modules' })
  verifyAsar(resources)
  const integrity = {
    algorithm: 'SHA256',
    hash: createHash('sha256').update(getRawHeader(asar).headerString).digest('hex'),
  }
  const main = await updatePlist(contents, bundleId, name, integrity)
  for (const suffix of ['', ' (Renderer)', ' (GPU)', ' (Plugin)']) {
    const helperName = name + ' Helper' + suffix
    const helper = await updatePlist(
      join(contents, 'Frameworks', helperName + '.app', 'Contents'),
      bundleId + '.helper',
      helperName,
    )
    if (!mac) await signBinary(helper.binary, helper.identifier, helper.file)
  }
  await writeFile(join(resources, 'THIRD_PARTY_NOTICES.txt'), notices)
  for (const file of guides) await cp(join('docs', file), join(resources, file))
  const engine = join(contents, framework)
  await sealFramework(engine, integrity)
  if (mac) {
    await run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', app])
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  } else {
    // The stock Intel runtime includes some unsigned helper tools. Give
    // every shipped executable a local signature just like the arm64 build.
    if (arch === 'x64')
      for (const binary of runtimeFiles.executables) {
        if (
          !binary.startsWith(join(contents, 'Frameworks') + sep) ||
          binary === engine ||
          binary.includes('.app' + sep + 'Contents' + sep + 'MacOS' + sep)
        )
          continue
        if (basename(dirname(binary)) === 'A') {
          const file = join(dirname(binary), 'Resources', 'Info.plist')
          await signBinary(binary, plist.parse(await readFile(file, 'utf8')).CFBundleIdentifier, file)
        } else await signBinary(binary, bundleId + '.' + basename(binary))
      }
    const metadata = join(dirname(engine), 'Resources', 'Info.plist')
    await signBinary(engine, plist.parse(await readFile(metadata, 'utf8')).CFBundleIdentifier, metadata)
    await signBinary(main.binary, main.identifier, main.file)
  }
  await archiveFolder(folder, destination, runtimeFiles)
}
