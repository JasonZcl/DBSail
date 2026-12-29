import { mkdir, mkdtemp, cp, rm } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { work, target, name, version, prepareDesktop, checksum, writeManifest } from './package-common.mjs'
import { createMacArchive } from './mac-archive.mjs'
import { packageInstaller, inspectInstaller } from './macos/installer.mjs'
import { verifyMac } from './verify-mac.mjs'

const requested = process.argv.slice(2)
const architectures = requested.length ? [...new Set(requested)] : ['arm64', 'x64']
if (architectures.some((a) => a !== 'arm64' && a !== 'x64')) throw Error('Expected arm64 or x64')
await mkdir(work, { recursive: true })
await mkdir(target, { recursive: true })
const base = name + '-' + version + '-macos-'
for (const arch of architectures) {
  const stage = await mkdtemp(join(work, 'mac-'))
  try {
    const archive = base + arch + '.pkg'
    const file = join(stage, archive)
    const appZip = join(stage, 'application.zip')
    console.log('Building ' + archive)
    const app = await prepareDesktop(stage, 'darwin', arch)
    await createMacArchive(stage, arch, app, appZip)
    await verifyMac(appZip, arch)
    await packageInstaller(stage, appZip, arch, file)
    await inspectInstaller(stage, file, arch, verifyMac)
    await cp(file, join(target, archive))
    const hash = await checksum(file)
    console.log(hash + '  ' + archive)
  } finally {
    if (stage.startsWith(work + sep + 'mac-'))
      await rm(stage, { recursive: true, force: true, maxRetries: 4 })
  }
}

await writeManifest()
