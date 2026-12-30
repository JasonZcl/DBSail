// Optional build-only Windows SDK. Never add the SDK to the app or PATH.
// Prefer a configured or installed SDK in signing.mjs. The build command
// never downloads a signing tool implicitly.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile, readdir, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { work } from '../package-common.mjs'

const sdk = '10.0.28000.3231'
const packageName = 'microsoft.windows.sdk.buildtools.' + sdk + '.nupkg'
const root = join(work, 'tools', 'windows-sdk-' + sdk)
const archive = join(root, packageName)
// SHA-512 of the Microsoft-authored, NuGet repository-signed .nupkg.
const digest = 'fjJ0UNwTSh+NLxbmmwEaTjU/cN+FYxR0XanWqGZ5X1IDv0B3MzXiIU/EFTPyb3zq7GLHuGuHV2CzAHBDEg09Nw=='
const prefix = 'bin/10.0.28000.0/x64/'
const files = [
  'signtool.exe',
  'signtool.exe.manifest',
  'mssign32.dll',
  'wintrust.dll',
  'wintrust.dll.ini',
  'Microsoft.Windows.Build.Signing.mssign32.dll.manifest',
  'Microsoft.Windows.Build.Signing.wintrust.dll.manifest',
  'Microsoft.Windows.Build.Appx.AppxPackaging.dll.manifest',
  'Microsoft.Windows.Build.Appx.AppxSip.dll.manifest',
  'Microsoft.Windows.Build.Appx.OpcServices.dll.manifest',
  'appxpackaging.dll',
  'appxsip.dll',
  'opcservices.dll',
]
export async function sdkSignTool(download = false) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Windows x64 is required.')
  const cached = existsSync(archive)
  let bytes
  if (!cached) {
    if (!download)
      throw Error('Install SDK Signing Tools, set DBSAIL_SIGNTOOL, or run npm run release:tools.')
    const url =
      'https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.buildtools/' + sdk + '/' + packageName
    const response = await fetch(url, { signal: AbortSignal.timeout(120000) })
    if (!response.ok || !response.url.startsWith('https://')) throw Error('Windows SDK download failed.')
    bytes = Buffer.from(await response.arrayBuffer())
  } else bytes = await readFile(archive)
  if (createHash('sha512').update(bytes).digest('base64') !== digest)
    throw Error('Unexpected Windows SDK archive digest.')
  const dir = join(root, 'x64')
  await mkdir(dir, { recursive: true })
  if (!(await lstat(dir)).isDirectory()) throw Error('Unexpected Windows SDK cache path.')
  if (!cached) await writeFile(archive, bytes, { flag: 'wx' })
  const entries = unzipSync(bytes, {
    filter: ({ name }) => name.startsWith(prefix) && files.includes(name.slice(prefix.length)),
  })
  for (const item of await readdir(dir, { withFileTypes: true }))
    if (!item.isFile() || !files.includes(item.name))
      throw Error('Unexpected file in the cached SDK tool directory.')
  for (const name of files) {
    const data = entries[prefix + name]
    if (!data) throw Error('Missing signing tool component: ' + name)
    const file = join(dir, name)
    if (!existsSync(file)) await writeFile(file, data, { flag: 'wx' })
    else if (!(await readFile(file)).equals(data)) throw Error('Unexpected signing tool component: ' + name)
  }
  return join(dir, 'signtool.exe')
}
