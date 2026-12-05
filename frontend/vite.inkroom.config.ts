import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/** Explicit local UI validation. No env files, external API or database proxy. */
export default defineConfig({
  plugins: [react()],
  envDir: false,
  define: {
    'import.meta.env.VITE_API_ROOT': JSON.stringify(''),
    'import.meta.env.VITE_BUILD_VERSION': JSON.stringify('local-inkroom-formal-20261022'),
  },
  server: { host: '127.0.0.1', port: 5176, strictPort: true, hmr: false },
  build: { outDir: '../output/inkroom-formal-dist-20261022' },
})
