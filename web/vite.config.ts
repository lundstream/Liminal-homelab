import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The visible product name comes from brand.json (docs/rebrand.md).
const brand = JSON.parse(readFileSync(new URL('../brand.json', import.meta.url), 'utf8')) as { name: string };

function brandHtml(): Plugin {
  return {
    name: 'brand-html',
    transformIndexHtml: (html) => html.replaceAll('%BRAND_NAME%', brand.name),
  };
}

// All assets are bundled locally; no CDN references anywhere.
export default defineConfig({
  plugins: [react(), brandHtml()],
  server: {
    port: 5400,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:3400', changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 800,
  },
});
