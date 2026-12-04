import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The Vite dev server serves the UI and proxies the WebSocket + media to the
// sync server, so the browser only ever talks to one origin.
export default defineConfig({
  root: 'web',
  plugins: [react()],
  publicDir: false,
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      '/ws': { target: 'ws://localhost:8080', ws: true },
      '/media': { target: 'http://localhost:8080' },
    },
  },
});
