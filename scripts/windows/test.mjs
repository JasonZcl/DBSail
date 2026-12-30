// Compile a private copy with its own current-user registry key and shortcut
// folders. This test never launches the public installer or a real uninstaller.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile, copyFile, readFile, readdir, mkdtemp, rm, unlink } from 'node:fs/promises'
import { join, dirname, resolve, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { extractFile } from '@electron/asar'
import { buildSetup, uninstaller, setupName } from './setup.mjs'
import { work, run, version, checksum } from '../package-common.mjs'

const system = join(process.env.SystemRoot, 'System32')
const reg = join(system, 'reg.exe')
const shell = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const hidden = { windowsHide: true }
async function whileLocked(path, action) {
  const child = spawn(
    shell,
    [
      '-NonInteractive',
      '-NoProfile',
      '-Command',
      "$ErrorActionPreference='Stop';for($i=0;;$i++){try{$f=[IO.File]::Open($env:DBSAIL_LOCK_TEST,'Open','Read','Read');break}catch{if($i -gt 60){throw};Start-Sleep -Milliseconds 150}};try{[Console]::WriteLine('ready');[Console]::ReadLine()|Out-Null}finally{$f.Close()}",
    ],
    { ...hidden, env: { ...process.env, DBSAIL_LOCK_TEST: path }, stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const finished = once(child, 'exit')
  try {
    const message = await Promise.race([once(child.stdout, 'data'), finished])
    assert.equal(String(message[0]).trim(), 'ready')
    await action()
  } finally {
    child.stdin.end('\n')
    await finished
  }
}

export async function testInstaller(app, stage) {
  const root = await mkdtemp(join(work, 'setup-test-'))
  const id = randomBytes(12).toString('hex')
  const key = 'HKCU\\Software\\DBSail.SetupTests.' + id
  const setup = join(root, setupName)
  const folder = join(root, '安装 DBSail')
  const exe = join(folder, 'DBSail.exe')
  const asar = join(folder, 'resources', 'app.asar')
  const uninstall = join(folder, uninstaller)
  const marker = join(folder, '保留资料.sql')
  const links = ['links', 'desktop'].map((n) => join(root, n, 'DBSail.lnk'))
  const markerSQL = "select 'keep';"
  const previous = process.env.DBSAIL_PRIOR_EXE
  const registered = async () =>
    run(reg, ['query', key, '/v', 'DisplayVersion', '/reg:64'], hidden)
      .then((r) => r.stdout.trim().split(/\s+/).at(-1))
      .catch(() => undefined)
  const install = async () => run(setup, ['/S'], { ...hidden, timeout: 180000 })
  const denied = () => assert.rejects(install, (e) => e.code === 2)
  const files = (await readdir(app, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => relative(app, join(e.parentPath, e.name)))
  async function checkInstalled(desktop = true) {
    assert.equal(await registered(), version)
    for (const rel of files)
      assert.equal(await checksum(join(folder, rel)), await checksum(join(app, rel)), rel)
    assert.ok(existsSync(uninstall))
    assert.equal(await checksum(uninstall), await checksum(join(stage, 'generated-uninstaller.exe')))
    assert.equal(await readFile(marker, 'utf8'), markerSQL)
    assert.ok(existsSync(links[0]))
    assert.equal(existsSync(links[1]), desktop)
  }
  try {
    await buildSetup({ app, stage, output: setup, test: { id, root } })
    await mkdir(folder)
    await writeFile(marker, markerSQL)
    await denied()
    assert.equal(await readFile(marker, 'utf8'), markerSQL)
    assert.equal(await registered(), undefined)
    console.log('PASS refuse an unrelated folder')
    await unlink(marker)
    await install()
    await writeFile(marker, markerSQL)
    await checkInstalled()
    console.log('PASS clean install, shortcuts, registration and all', files.length, 'files')
    for (const suite of ['--production', '--recovery']) {
      await run(process.execPath, ['scripts/e2e.mjs', '--desktop', suite], {
        ...hidden,
        env: { ...process.env, DBSAIL_EXE: exe, DBSAIL_E2E_CONFIG: '' },
        timeout: 180000,
      })
      console.log('PASS installed desktop', suite)
    }
    await whileLocked(exe, denied)
    await checkInstalled()
    await run(
      reg,
      ['add', key, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', '99.0.0', '/f', '/reg:64'],
      hidden,
    )
    await denied()
    assert.equal(await registered(), '99.0.0')
    await run(
      reg,
      ['add', key, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', version, '/f', '/reg:64'],
      hidden,
    )
    console.log('PASS locked application and downgrade protection')

    // Make the old content distinguishable so a partial update cannot pass.
    const notice = join(folder, 'THIRD_PARTY_NOTICES.txt')
    await writeFile(notice, 'prior release')
    await whileLocked(asar, denied)
    assert.match(await readFile(join(root, 'setup-test.ini'), 'latin1'), /Rollback=1/)
    assert.equal(await readFile(notice, 'utf8'), 'prior release')
    assert.equal(await checksum(asar), await checksum(join(app, 'resources', 'app.asar')))
    assert.equal((await readdir(folder)).filter((f) => f.endsWith('.tmp')).length, 0)
    console.log('PASS rollback while an existing resource is locked')
    await whileLocked(asar, async () => {
      await run(uninstall, ['/S'], { ...hidden, timeout: 60000 })
      for (let i = 0; i < 100; i++) {
        if ((await readFile(join(root, 'setup-test.ini'), 'latin1')).includes('Preflight=1')) break
        await delay(100)
      }
      assert.match(await readFile(join(root, 'setup-test.ini'), 'latin1'), /Preflight=1/)
      assert.equal(await registered(), version)
      assert.equal(await readFile(notice, 'utf8'), 'prior release')
    })
    console.log('PASS locked resource prevents partial uninstall')
    await unlink(notice)
    await unlink(asar)
    await unlink(links[1])
    await install()
    await checkInstalled(false)
    console.log('PASS repair missing payload without recreating an opted-out desktop shortcut')
    async function remove() {
      await run(uninstall, ['/S'], { ...hidden, timeout: 60000 })
      for (let i = 0; i < 150 && existsSync(uninstall); i++) await delay(100)
      assert.equal(await registered(), undefined)
      assert.ok(links.every((f) => !existsSync(f)))
      assert.deepEqual(await readdir(folder), ['保留资料.sql'])
      assert.equal(await readFile(marker, 'utf8'), markerSQL)
      console.log('PASS uninstall keeps user files')
    }
    // Only touch a copy of the prior payload and the test registration.
    // Never run the installed application or copy its uninstaller.
    const registeredExe = process.env.DBSAIL_REGISTERED_EXE
    if (registeredExe) {
      const old = dirname(resolve(registeredExe))
      const snapshot = join(root, 'prior')
      for (const rel of files) {
        const from = join(old, rel)
        if (!existsSync(from)) continue
        const copy = join(snapshot, rel)
        await mkdir(dirname(copy), { recursive: true })
        await copyFile(from, copy)
        await copyFile(copy, join(folder, rel))
      }
      const oldPackage = JSON.parse(
        extractFile(join(snapshot, 'resources', 'app.asar'), 'package.json').toString(),
      )
      assert.equal(oldPackage.name, 'dbsail')
      assert.match(oldPackage.version, /^\d+\.\d+\.\d+$/)
      assert.notEqual(oldPackage.version, version)
      await run(
        reg,
        ['add', key, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', oldPackage.version, '/f', '/reg:64'],
        hidden,
      )
      assert.equal(await registered(), oldPackage.version)
      await install()
      await checkInstalled(false)
      await run(process.execPath, ['scripts/e2e/upgrade.mjs'], {
        ...hidden,
        env: {
          ...process.env,
          DBSAIL_EXE: exe,
          DBSAIL_PRIOR_EXE: join(snapshot, 'DBSail.exe'),
          DBSAIL_E2E_CONFIG: '',
        },
      })
      console.log(
        'PASS registered upgrade from',
        oldPackage.version,
        'to',
        version,
        'including workspace, scripts, history, settings and draft',
      )
    }
    await remove()
    if (previous) {
      assert.ok(existsSync(previous), 'DBSAIL_PRIOR_EXE must point to the prior portable application')
      const old = dirname(resolve(previous))
      for (const rel of files) {
        if (!existsSync(join(old, rel))) continue
        await mkdir(dirname(join(folder, rel)), { recursive: true })
        await copyFile(join(old, rel), join(folder, rel))
      }
      await install()
      await checkInstalled()
      console.log('PASS upgrade from a portable application')
      await run(process.execPath, ['scripts/e2e/upgrade.mjs'], {
        ...hidden,
        env: { ...process.env, DBSAIL_EXE: exe, DBSAIL_PRIOR_EXE: previous, DBSAIL_E2E_CONFIG: '' },
      })
      console.log('PASS installed app opened its predecessor’s workspace with scripts, history and drafts')
      await remove()
    }
  } catch (error) {
    if (existsSync(join(root, 'setup-test.ini')))
      console.error('Installer diagnostics:', await readFile(join(root, 'setup-test.ini'), 'utf8'))
    throw error
  } finally {
    if (await registered()) await run(reg, ['delete', key, '/f', '/reg:64'], hidden)
    if (dirname(root) === work && root.startsWith(work + sep + 'setup-test-'))
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 180 })
  }
}
