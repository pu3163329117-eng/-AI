import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/** Separate local design entry. No API proxy, env files, production entry or dependencies. */
export default defineConfig({
  plugins: [react()],
  envDir: false,
  server: { host: '127.0.0.1', port: 5175, strictPort: true, hmr: false },
  preview: { host: '127.0.0.1', port: 5175, strictPort: true },
  build: { rollupOptions: { input: 'studio.html' } },
})
