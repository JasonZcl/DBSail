import { existsSync } from 'node:fs'
import { sdkSignTool } from './sdk.mjs'
import { readdir } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve, dirname } from 'node:path'
import { run, version, name, target, desktopInstallers, verifyReleaseChecksums } from '../package-common.mjs'

export const publicWindows = join(target, 'windows-public')
export const setupName = desktopInstallers[0]

function windows() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('Use Windows x64 for Windows release signing and verification.')
}

// The certificate stays in the Windows certificate store. Do not accept
// passwords, arbitrary shell commands, or a PFX on the command line.
export function signingOptions(env = process.env) {
  const thumbprint = (env.DBSAIL_SIGN_THUMBPRINT || '').trim().toUpperCase()
  if (!/^[0-9A-F]{40}$/.test(thumbprint))
    throw Error(
      'Set DBSAIL_SIGN_THUMBPRINT to the 40-hex thumbprint of your public code signing certificate.',
    )
  const store = env.DBSAIL_SIGN_STORE || 'CurrentUser'
  if (!['CurrentUser', 'LocalMachine'].includes(store))
    throw Error('Use CurrentUser or LocalMachine for DBSAIL_SIGN_STORE.')
  const stamp = new URL(env.DBSAIL_TIMESTAMP_URL || 'http://timestamp.digicert.com')
  if (
    !['https:', 'http:'].includes(stamp.protocol) ||
    stamp.username ||
    stamp.password ||
    stamp.search ||
    stamp.hash
  )
    throw Error('Expected an HTTP(S) timestamp server URL without credentials, query or fragment.')
  return { thumbprint, store, stamp: stamp.href }
}

async function signTool() {
  const explicit = process.env.DBSAIL_SIGNTOOL
  if (explicit) {
    if (!isAbsolute(explicit) || basename(explicit).toLowerCase() !== 'signtool.exe' || !existsSync(explicit))
      throw Error('DBSAIL_SIGNTOOL must be the full path to the Windows SDK signtool.exe.')
    return explicit
  }
  const sdk = join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin')
  const builds = existsSync(sdk) ? await readdir(sdk) : []
  for (const build of builds
    .filter((v) => /^\d+\.\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
    const exe = join(sdk, build, 'x64', 'signtool.exe')
    if (existsSync(exe)) return exe
  }
  return sdkSignTool()
}

async function inspect(command, env = {}) {
  windows()
  const shell = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'),
  )
  const { stdout } = await run(
    shell,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
        command,
    ],
    {
      windowsHide: true,
      timeout: 60000,
      env: { ...clean, PSModulePath: join(dirname(shell), 'Modules'), ...env },
    },
  )
  return JSON.parse(stdout.trim())
}

export async function preflight() {
  windows()
  const options = signingOptions()
  const tool = await signTool()
  const cert = await inspect(
    String.raw`
    $cert = Get-Item -LiteralPath ("Cert:\" + $env:DBSAIL_CERT_STORE + "\My\" + $env:DBSAIL_CERT_ID) -ErrorAction SilentlyContinue
    if ($null -eq $cert) { 'null'; return }
    [PSCustomObject]@{
      privateKey = $cert.HasPrivateKey
      current = $cert.NotBefore -le (Get-Date) -and $cert.NotAfter -gt (Get-Date)
      codeSigning = @(($cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.37' }).EnhancedKeyUsages.Value) -contains '1.3.6.1.5.5.7.3.3'
      selfIssued = $cert.Subject -eq $cert.Issuer
    } | ConvertTo-Json -Compress
  `,
    { DBSAIL_CERT_STORE: options.store, DBSAIL_CERT_ID: options.thumbprint },
  )
  if (!cert)
    throw Error(
      'Signing certificate not found in ' +
        options.store +
        '\\My. Check DBSAIL_SIGN_THUMBPRINT and DBSAIL_SIGN_STORE.',
    )
  if (!cert.privateKey || !cert.current || !cert.codeSigning || cert.selfIssued)
    throw Error('A current, CA-issued code signing certificate with a private key is required.')
  return { ...options, tool }
}

export async function signature(file) {
  return inspect(
    `
    $sign = Get-AuthenticodeSignature -LiteralPath $env:DBSAIL_CHECK_BINARY
    $info = (Get-Item -LiteralPath $env:DBSAIL_CHECK_BINARY).VersionInfo
    [PSCustomObject]@{
      status = [string]$sign.Status
      type = [string]$sign.SignatureType
      signer = [string]$sign.SignerCertificate.Thumbprint
      timestamped = $null -ne $sign.TimeStamperCertificate
      product = [string]$info.ProductName
      description = [string]$info.FileDescription
      version = [string]$info.ProductVersion
    } | ConvertTo-Json -Compress
  `,
    { DBSAIL_CHECK_BINARY: resolve(file) },
  )
}

export function requireSignature(info, thumbprint, setup = false) {
  if (setup && info.description !== 'DBSail Setup')
    throw Error('Expected the Windows installer, not another executable.')
  if (info.status !== 'Valid' || info.type !== 'Authenticode')
    throw Error('Invalid or missing embedded Windows signature (' + info.status + ').')
  if (!thumbprint || info.signer !== thumbprint) throw Error('Unexpected Windows signing certificate.')
  if (!info.timestamped) throw Error('Missing trusted timestamp.')
  if (info.product !== name || ![version, version + '.0'].includes(info.version))
    throw Error('Unexpected Windows product or release version.')
}

async function invokeTool(tool, args) {
  try {
    await run(tool, args, { windowsHide: true, timeout: 180000 })
  } catch (error) {
    throw Error([error.stdout, error.stderr, error.message].filter(Boolean).join('\n').slice(0, 2600))
  }
}
export function signArguments(config, file) {
  return [
    'sign',
    '/fd',
    'SHA256',
    '/sha1',
    config.thumbprint,
    '/s',
    'My',
    ...(config.store === 'LocalMachine' ? ['/sm'] : []),
    '/tr',
    config.stamp,
    '/td',
    'SHA256',
    resolve(file),
  ]
}
export async function verifySigned(file, config) {
  requireSignature(await signature(file), config.thumbprint, basename(file) === setupName)
  await invokeTool(config.tool, ['verify', '/pa', '/all', '/tw', resolve(file)])
}
export async function signAndVerify(file, config) {
  await invokeTool(config.tool, signArguments(config, file))
  await verifySigned(file, config)
  console.log('Verified embedded signature and timestamp on', basename(file))
}

// The public folder contains exactly one Windows setup and its one-entry
// checksum file. Do not mix internal builds, web archives or source here.
export async function checkPublicFiles(folder) {
  await verifyReleaseChecksums(folder, [setupName])
  return join(folder, setupName)
}
export async function verifyPublic(folder = publicWindows) {
  windows()
  if (!existsSync(folder)) {
    const candidate = join(target, setupName)
    const note = existsSync(candidate)
      ? ' Local test installer status: ' + (await signature(candidate)).status + '.'
      : ''
    throw Error(
      'No verified Windows release folder.' + note + ' Run the signed release build before distributing.',
    )
  }
  const setup = await checkPublicFiles(folder)
  const { thumbprint } = signingOptions()
  await verifySigned(setup, { thumbprint, tool: await signTool() })
  console.log('PASS Windows installer, product version, publisher, timestamp and SHA-256:', setup)
}
