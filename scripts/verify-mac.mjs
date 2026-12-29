import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { posix, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readArchive, readEntry as buffer } from './mac-archive.mjs'
import { createHash } from 'node:crypto'
import plist from 'plist'
import { inspectInstaller } from './macos/installer.mjs'
import { name, version, target, work } from './package-common.mjs'

// Static checks complement native codesign on macOS. They do not assert a
// trusted developer identity, a resource seal, notarization or launchability.
function checkCodePages(data, start, length, key) {
  const blob = data.subarray(start, start + length)
  assert.equal(blob.readUInt32BE(0), 0xfade0cc0, key + ' missing signature container')
  const count = blob.readUInt32BE(8)
  assert.ok(count && 12 + 8 * count <= blob.readUInt32BE(4) && blob.readUInt32BE(4) <= length, key)
  const record = Array.from({ length: count }, (_, i) => 12 + i * 8).find((i) => blob.readUInt32BE(i) === 0)
  assert.ok(record, key + ' missing CodeDirectory')
  const cd = blob.subarray(blob.readUInt32BE(record + 4))
  assert.equal(cd.readUInt32BE(0), 0xfade0c02, key)
  const slots = cd.readUInt32BE(28),
    limit = cd.readUInt32BE(32),
    offset = cd.readUInt32BE(16),
    size = cd[36]
  const algorithm = { 1: 'sha1', 2: 'sha256', 3: 'sha256', 4: 'sha384' }[cd[37]]
  const page = cd[39] ? 2 ** cd[39] : limit
  assert.ok(
    algorithm && limit > 0 && limit <= start && page > 0 && size >= 20,
    key + ' invalid CodeDirectory',
  )
  assert.equal(slots, Math.ceil(limit / page), key + ' page count')
  assert.ok(
    offset + slots * size <= cd.readUInt32BE(4) && cd.readUInt32BE(4) <= cd.length,
    key + ' invalid slot extent',
  )
  for (let n = 0; n < slots; n++) {
    const hash = createHash(algorithm)
      .update(data.subarray(n * page, Math.min((n + 1) * page, limit)))
      .digest()
      .subarray(0, size)
    if (!cd.subarray(offset + n * size, offset + (n + 1) * size).equals(hash))
      throw Error(key + ' code page mismatch ' + n)
  }
}

function checkBinary(data, arch, key) {
  const cpu = arch === 'arm64' ? 0x100000c : 0x1000007
  if (data.readUInt32BE(0) === 0xcafebabe) {
    const count = data.readUInt32BE(4)
    const records = Array.from({ length: count }, (_, i) => 8 + i * 20)
    const start = records.find((i) => data.readUInt32BE(i) === cpu)
    assert.ok(start, key + ' missing target architecture')
    data = data.subarray(
      data.readUInt32BE(start + 8),
      data.readUInt32BE(start + 8) + data.readUInt32BE(start + 12),
    )
  }
  assert.equal(data.readUInt32LE(0), 0xfeedfacf, key)
  assert.equal(data.readUInt32LE(4), cpu, key)
  const count = data.readUInt32LE(16)
  let pos = 32
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(pos) === 0x1d) {
      const start = data.readUInt32LE(pos + 8)
      assert.ok(
        start > 0 && start + data.readUInt32LE(pos + 12) <= data.length,
        key + ' invalid signature offsets',
      )
      checkCodePages(data, start, data.readUInt32LE(pos + 12), key)
      return
    }
    pos += data.readUInt32LE(pos + 4)
  }
  throw Error(key + ' missing LC_CODE_SIGNATURE')
}

export async function verifyMac(file, arch) {
  const root = name + '.app/Contents/'
  const resources = root + 'Resources/'
  const binding = resources + 'app.asar.unpacked/node_modules/@duckdb/node-bindings-darwin-' + arch + '/'
  const framework = root + 'Frameworks/Electron Framework.framework/'
  const engine = framework + 'Versions/A/Electron Framework'
  const required = new Set([
    root + 'MacOS/' + name,
    engine,
    binding + 'duckdb.node',
    binding + 'libduckdb.dylib',
  ])
  for (const suffix of ['', ' (Renderer)', ' (GPU)', ' (Plugin)']) {
    const helper = name + ' Helper' + suffix
    required.add(root + 'Frameworks/' + helper + '.app/Contents/MacOS/' + helper)
  }
  const links = new Map()
  const paths = new Set()
  let info,
    hash,
    embedded,
    images = 0
  await readArchive(file, async (entry, open) => {
    const key = entry.fileName
    assert.ok(
      !paths.has(key) &&
        !key.includes('default_app.asar') &&
        !key.endsWith('.dll') &&
        !key.includes('/work/'),
      key,
    )
    paths.add(key)
    const mode = entry.externalFileAttributes >>> 16
    if ((mode & 0o170000) === 0o120000) {
      const target = (await buffer(await open())).toString()
      assert.ok(!posix.isAbsolute(target))
      links.set(key, posix.join(posix.dirname(key), target))
    } else if (required.delete(key) || ((mode & 0o170000) === 0o100000 && !!(mode & 0o111))) {
      images++
      assert.ok((mode & 0o111) !== 0, 'Missing executable bit ' + key)
      const data = await buffer(await open())
      checkBinary(data, arch, key)
      if (key === engine) {
        const marker = Buffer.from('AGbevlPCksUGKNL8TSn7wGmJEuJsXb2A')
        const i = data.indexOf(marker)
        assert.ok(i >= 0)
        embedded = data.subarray(i + marker.length, i + marker.length + 34)
      }
    } else if (key === root + 'Info.plist') info = plist.parse((await buffer(await open())).toString())
    else if (key === resources + 'electron.icns') {
      const image = await buffer(await open())
      assert.equal(image.subarray(0, 4).toString(), 'icns')
      assert.equal(image.readUInt32BE(4), image.length)
    } else if (key === resources + 'app.asar') {
      const data = await buffer(await open())
      const header = data.subarray(16, 16 + data.readUInt32LE(12))
      hash = createHash('sha256').update(header).digest('hex')
      const { files } = JSON.parse(header.toString())
      for (const f of ['main.cjs', 'preload.cjs', 'child.cjs', 'ui']) assert.ok(files[f], f)
      assert.ok(files.ui.files.assets.files['appearance.js'])
    }
  })
  assert.deepEqual([...required], [])
  assert.ok(paths.has(resources + 'electron.icns') && paths.has(binding + 'package.json'))
  for (const locale of ['en', 'zh_CN']) {
    assert.ok(paths.has(resources + locale + '.lproj/'), locale + ' missing app localization')
    assert.ok(
      paths.has(framework + 'Versions/A/Resources/' + locale + '.lproj/locale.pak'),
      locale + ' missing Electron locale',
    )
  }
  assert.equal(info.CFBundleExecutable, name)
  assert.equal(info.CFBundleIdentifier, 'com.dbsail.workbench')
  assert.equal(info.CFBundleShortVersionString, version)
  assert.ok(hash)
  assert.equal(info.ElectronAsarIntegrity['Resources/app.asar'].hash, hash)
  const expected = createHash('sha256')
    .update('Resources/app.asarSHA256' + hash)
    .digest()
  assert.ok(embedded?.equals(Buffer.concat([Buffer.from([1, 1]), expected])))
  assert.equal(links.get(framework + 'Versions/Current'), framework + 'Versions/A')
  assert.ok(links.has(framework + 'Electron Framework'))
  for (const [alias, destination] of links) {
    const actual = destination.replace('/Versions/Current/', '/Versions/A/')
    assert.ok(
      actual.startsWith(root + 'Frameworks/') &&
        [...paths].some((path) => path === actual || path.startsWith(actual + '/')),
      alias,
    )
  }
  console.log(
    'Verified',
    arch,
    'macOS',
    info.LSMinimumSystemVersion,
    '·',
    paths.size,
    'entries,',
    links.size,
    'links and',
    images,
    'Mach-O images',
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await mkdir(work, { recursive: true })
  for (const arch of ['arm64', 'x64']) {
    const stage = await mkdtemp(join(work, 'verify-mac-'))
    try {
      await inspectInstaller(
        stage,
        join(target, name + '-' + version + '-macos-' + arch + '.pkg'),
        arch,
        verifyMac,
      )
    } finally {
      if (stage.startsWith(work + sep + 'verify-mac-'))
        await rm(stage, { recursive: true, force: true, maxRetries: 4 })
    }
  }
}
