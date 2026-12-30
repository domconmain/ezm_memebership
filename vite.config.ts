import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, '')
  return {
    plugins: [react()],
    server: {
      // Keep in step with PUBLIC_URL in .env. Payment links point at this port,
      // so fail loudly rather than drifting to another one.
      port: 5180,
      strictPort: true,
      proxy: { '/api': `http://127.0.0.1:${env.PORT || 3001}` },
    },
  }
})
