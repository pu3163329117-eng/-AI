import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/** Local learner-page QA: no private env, production proxy or real data. */
export default defineConfig({
  plugins: [react()],
  envDir: false,
  define: {
    'import.meta.env.VITE_API_ROOT': JSON.stringify(''),
    'import.meta.env.VITE_BUILD_VERSION': JSON.stringify('local-inkroom-pages-20261024'),
  },
  server: { host: '127.0.0.1', port: 5182, strictPort: true, hmr: false },
  build: { outDir: '../output/inkroom-pages-dist-20261024' },
})
