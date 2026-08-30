import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// BASE_PATH lets the same source deploy to a subpath (GitHub Pages:
// "/<repo>/") or a domain root (Netlify/Vercel/custom domain: "/").
// The GH Actions workflow sets it from the repo name automatically.
export default defineConfig({
  base: process.env.BASE_PATH || '/',
  plugins: [react()],
})
