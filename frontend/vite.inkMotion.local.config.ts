import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Isolated local sample: never load the working tree's private .env/public.
export default defineConfig({
  envDir: false, publicDir: false, plugins: [react()],
  define: { 'import.meta.env.VITE_API_ROOT': JSON.stringify(''), 'import.meta.env.VITE_APP_VERSION': JSON.stringify('local-ink-motion-20261025') },
  server: { host: '127.0.0.1', port: 5250, strictPort: true, proxy: { '/api': { target: 'http://127.0.0.1:8050', changeOrigin: false } } },
  build: { outDir: '../output/ink-motion-local-dist-20261025', emptyOutDir: false },
})
