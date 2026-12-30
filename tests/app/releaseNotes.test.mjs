import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  desktopInstallers,
  version,
  writeChecksum,
  verifyReleaseChecksums,
  checksum,
} from '../../scripts/package-common.mjs'
import { prepareNotes } from '../../scripts/release-notes.mjs'

const changes = '# Log\r\n\r\n## ' + version + '\r\n\r\n- 本版改动\r\n\r\n## 0.1.0\r\n\r\n- 历史记录'
async function sandbox(t, files = desktopInstallers) {
  const dir = await mkdtemp(join(tmpdir(), 'dbsail-release-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  for (const file of files) {
    const path = join(dir, file)
    await writeFile(path, 'fixture ' + file)
    await writeChecksum(path)
  }
  return dir
}

test('one sha256sum line per artifact uses the basename, two spaces, lowercase hex and LF without a BOM', async (t) => {
  const dir = await sandbox(t, [])
  const file = join(dir, 'installer with spaces.exe')
  await writeFile(file, 'abc')
  await writeChecksum(file)
  const expected =
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  installer with spaces.exe\n'
  assert.deepEqual(await readFile(file + '.sha256'), Buffer.from(expected))
})

test('release notes match three separate installer pairs and only the current changelog section', async (t) => {
  const dir = await sandbox(t)
  const notes = await prepareNotes(dir, changes)
  assert.match(notes, /本版改动/)
  assert.match(notes, /预发布版/)
  assert.doesNotMatch(notes, /历史记录|windows-public|source\.zip|web\.zip|SHA256SUMS/)
  assert.equal((await readdir(dir)).length, 6)
  for (const file of desktopInstallers) {
    assert.ok(notes.includes(file + '.sha256'))
    const line = (await checksum(join(dir, file))) + '  ' + file + '\n'
    assert.equal(await readFile(join(dir, file + '.sha256'), 'utf8'), line)
    assert.ok(notes.includes(line))
  }
  assert.equal(await prepareNotes(dir, changes), notes)
  await assert.rejects(prepareNotes(dir, '## 0.1.0\n- Old'), /CHANGELOG/)
  await assert.rejects(prepareNotes(dir, '## ' + version + '\n\n## 0.1.0\n- Old'), /CHANGELOG/)
})

test('release notes refuse missing pairs, extra files, empty installers and changed bytes without repairing them', async (t) => {
  const dir = await sandbox(t)
  for (const extra of ['connections.json', 'DBSail-' + version + '-SHA256SUMS.txt', 'unused.pkg.sha256']) {
    const unwanted = join(dir, extra)
    await writeFile(unwanted, 'unrelated')
    await assert.rejects(prepareNotes(dir, changes), /only/)
    await unlink(unwanted)
  }
  const path = join(dir, desktopInstallers[0])
  const original = await readFile(path + '.sha256')
  await writeFile(path, 'changed')
  await assert.rejects(prepareNotes(dir, changes), /SHA-256 mismatch/)
  assert.deepEqual(await readFile(path + '.sha256'), original)
  await writeFile(path, '')
  await assert.rejects(prepareNotes(dir, changes), /empty release file/)
  await assert.rejects(writeChecksum(path), /empty release file/)
  await unlink(path)
  await assert.rejects(prepareNotes(dir, changes), /only/)
  await writeFile(path, 'fixture')
  await unlink(path + '.sha256')
  await assert.rejects(prepareNotes(dir, changes), /only/)
})

test('each checksum is bound to one filename and digest, tolerating CRLF but not swapped or extra lines', async (t) => {
  const dir = await sandbox(t)
  const [, arm, intel] = desktopInstallers
  const path = join(dir, arm + '.sha256')
  const line = await readFile(path, 'utf8')
  const other = await readFile(join(dir, intel + '.sha256'), 'utf8')
  for (const invalid of [
    '',
    other,
    line.replace(arm, intel),
    line + other,
    line.replace('  ', ' '),
    '\uFEFF' + line,
  ]) {
    await writeFile(path, invalid)
    await assert.rejects(prepareNotes(dir, changes), /SHA-256 mismatch/)
  }
  await writeFile(path, line.replace('\n', '\r\n'))
  assert.ok(await prepareNotes(dir, changes))
})

test('repackaging a single platform or optional ZIP never refreshes checksums for other downloads', async (t) => {
  const dir = await sandbox(t)
  const win = join(dir, desktopInstallers[0])
  const mac = join(dir, desktopInstallers[1])
  const before = await readFile(mac + '.sha256')
  await writeFile(mac, 'unexpected change')
  await writeFile(win, 'rebuilt')
  await writeChecksum(win)
  const extras = ['sample-web.zip', 'sample-source.zip']
  const other = await sandbox(t, extras)
  assert.equal((await readdir(other)).length, 4)
  assert.equal((await verifyReleaseChecksums(other, extras)).length, 2)
  assert.deepEqual(await readFile(mac + '.sha256'), before)
  await assert.rejects(prepareNotes(dir, changes), /arm64\.pkg\.sha256/)
  await writeChecksum(mac)
  assert.ok(await prepareNotes(dir, changes))
})
