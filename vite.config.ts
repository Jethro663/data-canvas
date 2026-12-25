import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// `npm run dev` serves the UI with hot reload on :5173 and forwards /api to
// the J-D-C service (start it separately: node server/main.mjs --no-open).
// The proxy drops the Origin header so the service's same-origin check passes.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.JDC_PORT || 4848}`,
        changeOrigin: true,
        configure: (proxy) => { proxy.on('proxyReq', (req) => req.removeHeader('origin')) },
      },
    },
  },
  // license: writes dist/.vite/license.md, the notices of the libraries bundled into the UI.
  build: { chunkSizeWarningLimit: 2000, license: true },
})
