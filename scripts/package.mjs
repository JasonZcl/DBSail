import {
  pkg,
  guides,
  name,
  work,
  target,
  extras,
  prepareDesktop,
  electronVersion,
  electronArchive,
  sealElectron,
  writeChecksum,
} from './package-common.mjs'
import { buildSetup, setupName } from './windows/setup.mjs'
import { preflight, publicWindows, signAndVerify, verifyPublic, verifySigned } from './windows/signing.mjs'
import { packager } from '@electron/packager'
import { createWriteStream, existsSync } from 'node:fs'
import { writeFile, mkdir, cp, mkdtemp, readdir, rm, rename } from 'node:fs/promises'
import { dirname, resolve, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import yazl from 'yazl'

await mkdir(work, { recursive: true })
const mode = process.argv[2] || '--installer'
if (!['--installer', '--unpacked', '--extras', '--test-installer', '--signed'].includes(mode))
  throw Error('Expected --installer, --unpacked, --extras, --signed or --test-installer')

await mkdir(mode === '--extras' ? extras : target, { recursive: true })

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
  await writeChecksum(dest)
  console.log('Archived', relative(process.cwd(), dest))
}
async function packageWindows() {
  if (process.platform !== 'win32' && mode !== '--extras')
    throw Error('Use a Windows x64 host to build the Windows installer.')
  const signing = mode === '--signed' ? await preflight() : undefined
  if (signing && existsSync(publicWindows))
    throw Error('Signed release directory already exists. Check it or bump the release version.')
  const stage = await mkdtemp(join(work, 'pack-'))
  try {
    const version = pkg.version,
      base = name + '-' + version
    const { bindings, notices, input, installBinding, verifyAsar } = await prepareDesktop(
      stage,
      'win32',
      'x64',
    )
    if (mode === '--extras') {
      const archives = [base + '-web.zip', base + '-source.zip']
      const web = join(stage, 'web')
      await mkdir(web)
      for (const entry of ['web.cjs', 'child.cjs', 'ui'])
        await cp(join('dist', entry), join(web, entry), { recursive: true })
      await installBinding(web)
      for (const file of ['package.json', 'package-lock.json'])
        await cp(join(bindings, file), join(web, file))
      await writeFile(join(web, 'THIRD_PARTY_NOTICES.txt'), notices)
      await cp('scripts/team-users.mjs', join(web, 'team-users.mjs'))
      for (const name of ['团队部署.md', ...guides]) await cp(join('docs', name), join(web, name))
      await zip(join(extras, archives[0]), [[web, 'DBSail-Web', true]])
      const folders = ['assets', 'public', 'src', 'tests', 'scripts', 'docs']
      const files = [
        'package.json',
        'package-lock.json',
        'README.md',
        'Dockerfile',
        'compose.yaml',
        '.dockerignore',
        'CHANGELOG.md',
        'vite.config.ts',
        'tsconfig.json',
        'index.html',
        '.gitignore',
        '.gitattributes',
        '.editorconfig',
        '.prettierrc.json',
      ]
      await zip(
        join(extras, archives[1]),
        [...folders, ...files].map((file) => [file, 'DBSail/' + file, folders.includes(file)]),
      )
    } else {
      const [appDir] = await packager({
        dir: input,
        name,
        out: mode === '--unpacked' ? target : stage,
        appVersion: version,
        platform: 'win32',
        arch: 'x64',
        asar: { unpackDir: 'node_modules' },
        electronVersion,
        icon: resolve('dist/sail.ico'),
        overwrite: true,
        prune: false,
        win32metadata: { CompanyName: 'DBSail', ProductName: name, FileDescription: 'DBSail · 库帆' },
        electronZipDir: dirname(await electronArchive('win32', 'x64')),
      })
      const exe = join(appDir, name + '.exe')
      await sealElectron(exe)
      verifyAsar(join(appDir, 'resources'))
      await writeFile(join(appDir, 'THIRD_PARTY_NOTICES.txt'), notices)
      for (const file of guides) await cp(join('docs', file), join(appDir, file))
      console.log('Desktop:', exe)
      if (signing) {
        // Sign after the resource editor, integrity data and Electron fuses.
        // An incomplete or failed release never replaces a local installer.
        await signAndVerify(exe, signing)
        const folder = join(stage, 'windows-public')
        await mkdir(folder)
        const setup = join(folder, setupName)
        await buildSetup({ app: appDir, stage, output: setup, sign: true })
        await verifySigned(join(stage, 'generated-uninstaller.exe'), signing)
        await signAndVerify(setup, signing)
        await writeChecksum(setup)
        await verifyPublic(folder)
        await rename(folder, publicWindows)
        console.log('Verified Windows distribution:', publicWindows)
      } else if (mode === '--installer') {
        const setup = join(stage, setupName)
        await buildSetup({ app: appDir, stage, output: setup })
        const output = join(target, setupName)
        await cp(setup, output)
        await writeChecksum(output)
        console.log('Local test installer (unsigned):', output)
      } else if (mode === '--test-installer') {
        const { testInstaller } = await import('./windows/test.mjs')
        await testInstaller(appDir, stage)
      }
    }
  } finally {
    if (stage.startsWith(work + sep + 'pack-'))
      await rm(stage, { recursive: true, force: true, maxRetries: 5 })
  }
}
if (process.platform === 'darwin' && mode === '--installer') await import('./macos/package.mjs')
else await packageWindows()
