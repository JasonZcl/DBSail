import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { name, version, checksum, validateDesktopEntries } from '../../scripts/package-common.mjs'
import {
  signingOptions,
  signArguments,
  signature,
  requireSignature,
  checkPublicFiles,
  setupName,
} from '../../scripts/windows/signing.mjs'

const thumbprint = 'A1'.repeat(20)
const env = { DBSAIL_SIGN_THUMBPRINT: thumbprint.toLowerCase() }
test('Windows release requires an explicitly chosen signer and SHA-256 for both digests', () => {
  assert.throws(() => signingOptions({}), /THUMBPRINT/)
  assert.throws(() => signingOptions({ ...env, DBSAIL_SIGN_STORE: 'Root' }), /STORE/)
  assert.throws(() => signingOptions({ ...env, DBSAIL_SIGN_THUMBPRINT: thumbprint + ' /a' }))
  for (const stamp of ['file:///test', 'https://user:secret@example.com', 'https://tsa.invalid/?token=value'])
    assert.throws(() => signingOptions({ ...env, DBSAIL_TIMESTAMP_URL: stamp }))
  const config = signingOptions({
    ...env,
    DBSAIL_SIGN_STORE: 'LocalMachine',
    DBSAIL_TIMESTAMP_URL: 'https://tsa.example/time',
  })
  const file = resolve('folder with spaces', setupName)
  assert.deepEqual(signArguments(config, file), [
    'sign',
    '/fd',
    'SHA256',
    '/sha1',
    thumbprint,
    '/s',
    'My',
    '/sm',
    '/tr',
    'https://tsa.example/time',
    '/td',
    'SHA256',
    file,
  ])
  assert.ok(!signArguments(signingOptions(env), file).includes('/sm'))
})

test('Windows release checks signer, embedded trust, timestamp, product and exact version together', () => {
  const info = {
    status: 'Valid',
    type: 'Authenticode',
    signer: thumbprint,
    timestamped: true,
    product: name,
    version,
  }
  requireSignature(info, thumbprint)
  assert.throws(() => requireSignature({ ...info, description: 'DBSail' }, thumbprint, true))
  requireSignature({ ...info, description: 'DBSail Setup' }, thumbprint, true)
  for (const item of [
    { status: 'NotSigned' },
    { status: 'HashMismatch' },
    { type: 'Catalog' },
    { signer: 'A2'.repeat(20) },
    { timestamped: false },
    { product: 'test' },
    { version: '0.0.0' },
  ]) {
    assert.throws(() => requireSignature({ ...info, ...item }, thumbprint))
  }
})

test('Windows public release accepts only the named .exe and .exe.sha256 pair with matching bytes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dbsail-release-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, setupName)
  const sidecar = file + '.sha256'
  await assert.rejects(checkPublicFiles(dir))
  await writeFile(file, 'test fixture')
  const line = (await checksum(file)) + '  ' + setupName + '\n'
  await writeFile(sidecar, line)
  assert.equal(await checkPublicFiles(dir), file)
  await writeFile(sidecar, line + line)
  await assert.rejects(checkPublicFiles(dir), /mismatch/)
  await writeFile(sidecar, line.replace(setupName, 'wrong.exe'))
  await assert.rejects(checkPublicFiles(dir), /mismatch/)
  await writeFile(sidecar, line)
  await writeFile(file, 'changed')
  await assert.rejects(checkPublicFiles(dir), /mismatch/)
  await writeFile(file, 'test fixture')
  await writeFile(join(dir, 'source.zip'), 'private')
  await assert.rejects(checkPublicFiles(dir), /only/)
})

test(
  'Windows rejects a real unsigned binary even if its file name matches the expected installer',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'dbsail-windows-test-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const file = join(dir, setupName)
    await writeFile(file, 'unsigned test fixture')
    const info = await signature(file)
    assert.notEqual(info.status, 'Valid')
    assert.throws(() => requireSignature(info, thumbprint))
  },
)

test('release rejects unplanned renderer files including drafts, database files, private keys and source maps', () => {
  const native = 'node_modules/@duckdb/node-bindings-win32-x64'
  const files = ['duckdb.node', 'duckdb.dll', 'LICENSE', 'package.json']
  const entries = [
    '/child.cjs',
    '/main.cjs',
    '/preload.cjs',
    '/package.json',
    '/sail.png',
    '/sail.ico',
    '/ui/index.html',
    '/ui/assets/appearance.js',
    '/ui/assets/index-ABcd_123.css',
    '/ui/assets/index-0dcd-123.js',
    ...files.map((f) => '/' + native + '/' + f),
  ]
  const check = (items) => validateDesktopEntries(items, 'win32', native, files)
  check(entries)
  for (const file of [
    '.env',
    'connections.json',
    'test.sqlite',
    'assets/test.pfx',
    'assets/index-0dcd-123.js.map',
    'assets/unexpected.js',
    '../work/drafts.json',
  ]) {
    assert.throws(() => check([...entries, '/ui/' + file]), /Unexpected/)
  }
  assert.throws(() => check(entries.slice(1)), /Missing/)
  assert.throws(() => check(entries.filter((f) => !f.endsWith('.css'))), /styles/)
})
