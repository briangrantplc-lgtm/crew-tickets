import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// Builds into ../prints, which GitHub Pages serves as it is. Relative paths, so it works at any address.
export default defineConfig({
  base: './',
  build: {
    outDir: '../prints',
    emptyOutDir: true,
    rollupOptions: {
      // office.js is what LineworX's own pages load to turn print work into tickets and fill in the billing template.
      input: { index: 'index.html', office: 'src/office.ts' },
      preserveEntrySignatures: 'exports-only',
      output: { entryFileNames: (c) => (c.name === 'office' ? 'office.js' : 'assets/[name]-[hash].js') },
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',      // the new version waits until src/lib/update.ts says it is safe
      injectRegister: false,
      manifest: false,             // LineworX is the app people install
      workbox: {
        importScripts: ['sw-takeover.js'], globIgnores: ['sw-takeover.js'], maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        globPatterns: ['**/*.{js,mjs,css,html}'],
        // Shared with LineworX, one folder up. Build again after changing it, so devices fetch the new one.
        additionalManifestEntries: [{ url: '../hours.js', revision: createHash('md5').update(readFileSync('../hours.js')).digest('hex') }],
        runtimeCaching: [{ urlPattern: /\/(config\.js|icons\/.*)$/, handler: 'NetworkFirst', options: { cacheName: 'lineworx-prints-shared' } }],
      },
    }),
  ],
})
