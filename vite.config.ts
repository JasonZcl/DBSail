import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [react()],
  // React Flow needs the memo cache helper. Use React 19's built-in entry
  // instead of bundling the compatibility runtime for earlier React versions.
  resolve: { alias: [{ find: /^react-compiler-runtime$/, replacement: 'react/compiler-runtime' }] },
  build: {
    outDir: 'dist/ui',
    emptyOutDir: true,
    target: 'chrome135',
    chunkSizeWarningLimit: 1400,
  },
  server: { host: '127.0.0.1', strictPort: true, port: 5173 },
})
