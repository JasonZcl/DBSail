import { build } from 'esbuild'
import { build as buildUi } from 'vite'
import { mkdir, writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'

export const nodeBuild = {
  entryPoints: {
    main: 'src/desktop/main.ts',
    preload: 'src/desktop/preload.ts',
    web: 'src/server/web.ts',
    child: 'src/server/child.ts',
  },
  bundle: true,
  outdir: 'dist',
  format: 'cjs',
  target: 'node24',
  platform: 'node',
  outExtension: { '.js': '.cjs' },
  // SSH uses the library's portable implementation in both Electron and Node.
  // Do not load optional add-ons compiled for a different Node ABI.
  plugins: [
    {
      name: 'portable-ssh',
      setup(build) {
        build.onResolve(
          { filter: /^(cpu-features|\.\/crypto\/build\/Release\/sshcrypto\.node)$/ },
          (args) => ({ path: args.path, namespace: 'optional-ssh-addon' }),
        )
        build.onLoad({ filter: /.*/, namespace: 'optional-ssh-addon' }, () => ({
          contents: "throw new Error('Optional native extension disabled')",
        }))
      },
    },
  ],
  external: ['electron', 'pg-native', 'cloudflare:sockets', '@duckdb/node-bindings-*'],
  logLevel: 'info',
}

function iconChunk(type, data) {
  const header = Buffer.alloc(8)
  header.write(type, 0, 'ascii')
  header.writeUInt32BE(data.length + 8, 4)
  return Buffer.concat([header, data])
}

export async function icon() {
  await mkdir('dist', { recursive: true })
  const pngs = []
  for (const size of [16, 24, 32, 48, 64, 128, 256]) {
    const png = await sharp('assets/sail.svg', { density: 600 }).resize(size, size).png().toBuffer()
    pngs.push(png)
  }
  await writeFile('dist/sail.png', pngs.at(-1))
  await writeFile('dist/sail.ico', await pngToIco(pngs))
  // PNG-backed ICNS entries for Finder, the Dock and Retina displays.
  const sizes = {
    icp4: 16,
    icp5: 32,
    icp6: 64,
    ic07: 128,
    ic08: 256,
    ic09: 512,
    ic10: 1024,
    ic11: 32,
    ic12: 64,
    ic13: 256,
    ic14: 512,
  }
  const chunks = []
  for (const [type, size] of Object.entries(sizes)) {
    const png = await sharp('assets/sail.svg', { density: 1600 }).resize(size, size).png().toBuffer()
    chunks.push(iconChunk(type, png))
  }
  await writeFile('dist/sail.icns', iconChunk('icns', Buffer.concat(chunks)))
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/build.mjs')) {
  if (process.argv.includes('--server-only')) await build(nodeBuild)
  else await Promise.all([build(nodeBuild), icon(), buildUi()])
}
