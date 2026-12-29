import { writeFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import plist from 'plist'
import { SaxesParser } from 'saxes'
import { run, version } from '../package-common.mjs'

const silicon = (arch) => (arch === 'arm64' ? 'arm64' : 'x86_64')
const bundle = 'com.dbsail.workbench'
const receipt = bundle + '.pkg'
const onMac = process.platform === 'darwin'

function distribution(arch) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<installer-gui-script minSpecVersion="2">
 <title>DBSail ${version}</title>
 <options customize="never" require-scripts="false" hostArchitectures="${silicon(arch)}"/>
 <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
 <volume-check><allowed-os-versions><os-version min="13.0"/></allowed-os-versions></volume-check>
 <choices-outline><line choice="default"><line choice="app"/></line></choices-outline>
 <choice id="default"/>
 <choice id="app" visible="false"><pkg-ref id="${receipt}"/></choice>
 <pkg-ref id="${receipt}" version="${version}" onConclusion="none">${onMac ? '' : '#'}DBSail.pkg</pkg-ref>
 <pkg-ref id="${receipt}"><must-close><app id="${bundle}"/></must-close></pkg-ref>
</installer-gui-script>`
}
async function portable(stage, args) {
  const binary = join(stage, process.platform === 'win32' ? 'mac-package.exe' : 'mac-package')
  await run('go', ['build', '-trimpath', '-mod=readonly', '-o', binary, '.'], {
    cwd: resolve('scripts/macos/pkg'),
    windowsHide: true,
  })
  const { stdout } = await run(binary, args, { windowsHide: true })
  if (stdout) console.log(stdout.trim())
}
export async function packageInstaller(stage, archive, arch, output) {
  const xml = join(stage, 'Distribution.xml')
  await writeFile(xml, distribution(arch))
  if (!onMac) return portable(stage, ['pack', stage, archive, output, version, xml])
  const rules = join(stage, 'components.plist')
  await writeFile(
    rules,
    plist.build([
      {
        RootRelativeBundlePath: 'DBSail.app',
        BundleIsRelocatable: false,
        BundleIsVersionChecked: true,
        BundleHasStrictIdentifier: true,
        BundleOverwriteAction: 'upgrade',
      },
    ]),
  )
  await run('/usr/bin/pkgbuild', [
    '--root',
    join(stage, 'bundle'),
    '--identifier',
    receipt,
    '--version',
    version,
    '--install-location',
    '/Applications',
    '--component-plist',
    rules,
    join(stage, 'DBSail.pkg'),
  ])
  await run('/usr/bin/productbuild', ['--distribution', xml, '--package-path', stage, output])
}
async function checkMetadata(expanded, arch) {
  const tags = new Map()
  for (const path of ['Distribution', 'DBSail.pkg/PackageInfo']) {
    const parser = new SaxesParser()
    const stack = []
    parser.on('opentag', ({ name, attributes }) => {
      stack.push(name)
      const key = stack.join('/')
      if (tags.has(key)) tags.set(key, null)
      else tags.set(key, attributes)
    })
    parser.on('closetag', () => stack.pop())
    parser.write(await readFile(join(expanded, path), 'utf8')).close()
  }
  const info = tags.get('pkg-info')
  const app = tags.get('pkg-info/bundle')
  if (
    tags.get('installer-gui-script/options')?.hostArchitectures !== silicon(arch) ||
    info?.identifier !== receipt ||
    info.version !== version ||
    info['install-location'] !== '/Applications' ||
    tags.has('pkg-info/scripts') ||
    app?.id !== bundle ||
    app.CFBundleVersion !== version ||
    tags.get('pkg-info/upgrade-bundle/bundle')?.id !== bundle
  )
    throw Error('Unexpected package destination, architecture or upgrade identity')
}

export async function inspectInstaller(stage, file, arch, verifyMac) {
  if (!onMac) {
    const zip = join(stage, 'verify.zip')
    await portable(stage, ['verify', file, zip, version, silicon(arch)])
    await verifyMac(zip, arch)
    return
  }
  const expanded = join(stage, 'expanded')
  await run('/usr/sbin/pkgutil', ['--expand-full', file, expanded])
  await checkMetadata(expanded, arch)
  const payload = join(expanded, 'DBSail.pkg', 'Payload')
  await verifyMac(payload, arch)
  const app = join(payload, 'DBSail.app')
  const meta = plist.parse(await readFile(join(app, 'Contents', 'Info.plist'), 'utf8'))
  if (meta.CFBundleIdentifier !== bundle || meta.CFBundleVersion !== version)
    throw Error('Unexpected package identity')
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  await run('/usr/bin/lipo', [join(app, 'Contents', 'MacOS', 'DBSail'), '-verify_arch', silicon(arch)])
  console.log('Verified macOS package', arch)
}
