import { createServer } from 'vite'
import { spawn } from 'node:child_process'
import { build } from 'esbuild'
import electron from 'electron'
import { icon, nodeBuild } from './build.mjs'

await Promise.all([build(nodeBuild), icon()])
const server = await createServer({
  plugins: [
    {
      name: 'dev-csp',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) => html.replace(/<meta http-equiv="Content-Security-Policy".+?>/, ''),
      },
    },
  ],
})
await server.listen()
const app = spawn(electron, ['.'], {
  stdio: 'inherit',
  env: { ...process.env, DBSAIL_DEV: '1' },
})
app.once('close', async (code) => {
  await server.close()
  process.exit(code ?? 0)
})
