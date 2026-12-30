import { join, resolve, relative, dirname, sep } from 'node:path'
import { mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import { checksum, run, version, work } from '../package-common.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const archiveHash = 'ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8'
export { setupName } from './signing.mjs'
export const uninstaller = 'Uninstall DBSail.exe'

async function compiler(stage) {
  if (process.env.DBSAIL_MAKENSIS) return resolve(process.env.DBSAIL_MAKENSIS)
  const archive = join(work, 'tools', 'nsis-3.13.zip')
  if (!existsSync(archive) || (await checksum(archive)) !== archiveHash) {
    await mkdir(dirname(archive), { recursive: true })
    const download = join(stage, 'nsis.zip')
    const shell = join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    await run(
      shell,
      ['-NoProfile', '-NonInteractive', '-File', join(here, 'nsis.ps1'), '-Destination', download],
      { windowsHide: true },
    )
    if ((await checksum(download)) !== archiveHash)
      throw Error('NSIS 3.13 integrity check failed. Set DBSAIL_MAKENSIS to a local makensis.exe.')
    await writeFile(archive, await readFile(download))
  }
  const bytes = await readFile(archive)
  const root = join(stage, 'nsis-3.13')
  for (const [p, data] of Object.entries(unzipSync(bytes))) {
    if (p.endsWith('/')) continue
    const dest = resolve(stage, p)
    if (!dest.startsWith(root + sep)) throw Error('Unexpected NSIS archive entry')
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, data, { flag: 'wx' })
  }
  return join(root, 'Bin', 'makensis.exe')
}

// Derive both the installer and uninstaller's exact file list at compile time.
// Neither side trusts file lists in a writable installation directory.
async function fileList(app, stage) {
  let size = 0
  const files = [],
    dirs = []
  async function walk(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const input = join(path, entry.name)
      const item = relative(app, input).replaceAll('/', '\\')
      if (/[\x00-\x1f"$!*?:]/u.test(item) || item.length > 132) throw Error('Unexpected package path ' + item)
      if (entry.isDirectory()) {
        dirs.push(item)
        await walk(input)
      } else if (entry.isFile()) {
        files.push(item)
        size += (await stat(input)).size
      } else throw Error('Unexpected file type in desktop build')
    }
  }
  await walk(app)
  if (!files.includes('DBSail.exe') || !files.includes('resources\\app.asar'))
    throw Error('Desktop build incomplete')
  // Activate the executable last. During replacement the original is held in the rollback area.
  files.splice(files.indexOf('DBSail.exe'), 1)
  files.push(uninstaller, 'DBSail.exe')
  const list = (name, items) => [
    '!macro ' + name + ' Action',
    ...items.map((s) => '  !insertmacro ${Action} "' + s + '"'),
    '!macroend',
  ]
  const path = join(stage, 'payload.nsh')
  await writeFile(
    path,
    '\uFEFF' +
      [
        '!define InstalledKB ' + Math.ceil(size / 1024),
        ...list('ForFiles', files),
        ...list('ForDirs', dirs),
        ...list('ForDirsReverse', dirs.slice().reverse()),
      ].join('\n') +
      '\n',
  )
  return path
}

export async function buildSetup({ app, stage, output, test, sign = false }) {
  if (process.platform !== 'win32') throw Error('Windows installer requires a Windows build host.')
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Expected a numeric release version')
  if (test && (!test.root.startsWith(work + sep + 'setup-test-') || !/^[a-f0-9]{24}$/.test(test.id)))
    throw Error('Invalid test sandbox')
  if (sign && test) throw Error('Sandbox installers cannot be signed.')
  if ((test || sign) && /["'%!$\r\n]/.test(process.execPath))
    throw Error('Unexpected Node.js executable path.')
  const defs = {
    ...(test || sign ? { FinalizeNode: process.execPath, FinalizeMode: sign ? '--sign' : '--test' } : {}),
    AppSource: app,
    AppVersion: version,
    Output: output,
    Manifest: await fileList(app, stage),
    SetupIcon: resolve('dist', 'sail.ico'),
    ...(test ? { TestRoot: test.root, TestId: test.id } : {}),
  }
  const tool = await compiler(stage)
  const options = { windowsHide: true, maxBuffer: 1024 * 1024 * 3, env: { ...process.env } }
  delete options.env.NSISDIR
  options.env.DBSAIL_NSIS_STAGE = stage
  const args = [
    '/V2',
    '/NOCD',
    '/WX',
    '/INPUTCHARSET',
    'UTF8',
    ...Object.entries(defs).map(([k, v]) => '/D' + k + '=' + v),
    join(here, 'setup.nsi'),
  ]
  try {
    await run(tool, args, options)
  } catch (e) {
    throw Error([e.stdout, e.stderr, e.message].filter(Boolean).join('\n').slice(0, 3500))
  }
  console.log('Installer:', output)
}
