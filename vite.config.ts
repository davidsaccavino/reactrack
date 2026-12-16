import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

// BASE_PATH lets the same source deploy to a subpath (GitHub Pages:
// "/<repo>/") or a domain root (Netlify/Vercel/custom domain: "/").
// The GH Actions workflow sets it from the repo name automatically.
// The native (Capacitor) build must use the default "/".
export default defineConfig({
  base: process.env.BASE_PATH || '/',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [react()],
})
