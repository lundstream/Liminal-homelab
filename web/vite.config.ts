import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The visible product name, the mark, the favicon and the theme colours come from brand.json
// (docs/rebrand.md). Its files (paths relative to the repository root) are served and built
// under /brand/<file name>; nothing in the web app names them by path.
const root = new URL('../', import.meta.url);
const brand = JSON.parse(readFileSync(new URL('brand.json', root), 'utf8')) as {
  name: string; mark: string; favicon: string; themeColorLight: string; themeColorDark: string;
};
const brandFiles = [brand.mark, brand.favicon].map((p) => ({ name: basename(p), source: () => readFileSync(new URL(p, root)) }));

function brandPlugin(): Plugin {
  return {
    name: 'brand',
    transformIndexHtml: (html) => html
      .replaceAll('%BRAND_NAME%', brand.name)
      .replaceAll('%BRAND_FAVICON%', `/brand/${basename(brand.favicon)}`)
      .replaceAll('%BRAND_THEME_LIGHT%', brand.themeColorLight)
      .replaceAll('%BRAND_THEME_DARK%', brand.themeColorDark),
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = brandFiles.find((b) => req.url === `/brand/${b.name}`);
        if (!f) return next();
        res.setHeader('Content-Type', 'image/svg+xml');
        res.end(f.source());
      });
    },
    generateBundle() {
      for (const f of brandFiles) this.emitFile({ type: 'asset', fileName: `brand/${f.name}`, source: f.source() });
    },
  };
}

// All assets, fonts included, are bundled or served locally; no CDN references anywhere.
export default defineConfig({
  plugins: [react(), brandPlugin()],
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
