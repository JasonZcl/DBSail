// Invoked synchronously by NSIS before embedding the uninstaller. Tests use
// the very same hook and compare the entire generated file after installation.
import { copyFile, lstat } from 'node:fs/promises'
import { join, resolve, dirname, basename } from 'node:path'
import { work } from '../package-common.mjs'
import { preflight, signAndVerify } from './signing.mjs'

const [mode, input] = process.argv.slice(2)
const stage = resolve(process.env.DBSAIL_NSIS_STAGE || '.')
if (
  !['--test', '--sign'].includes(mode) ||
  dirname(stage) !== work ||
  !/^pack-[a-zA-Z0-9]+$/.test(basename(stage)) ||
  !input ||
  !(await lstat(input)).isFile()
)
  throw Error('Expected a private NSIS build.')
const output = join(stage, 'generated-uninstaller.exe')
await copyFile(input, output)
if (mode === '--sign') {
  await signAndVerify(output, await preflight())
  await copyFile(output, input)
}
