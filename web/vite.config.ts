import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// All assets are bundled locally; no CDN references anywhere.
export default defineConfig({
  plugins: [react()],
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
