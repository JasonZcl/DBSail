import { sdkSignTool } from './sdk.mjs'
import { preflight, verifyPublic, signature } from './signing.mjs'

try {
  if (process.argv[2] === '--tools') {
    const exe = await sdkSignTool(true)
    const info = await signature(exe)
    if (info.status !== 'Valid' || !info.timestamped) throw Error('Invalid Microsoft SDK signature.')
    console.log('Verified local SDK signing tools:', exe)
  } else if (process.argv[2] === '--preflight') {
    await preflight()
    console.log('PASS Windows signing prerequisites. No files signed.')
  } else if (process.argv[2] === '--check') {
    await verifyPublic()
  } else throw Error('Use --preflight or --check.')
} catch (err) {
  console.error('Windows release blocked:', err.message)
  process.exitCode = 1
}
