import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react()],
  build: {
    outDir: path.join(import.meta.dirname, '../../dist/renderer'), emptyOutDir: true, target: 'esnext', chunkSizeWarningLimit: 4000, modulePreload: { polyfill: false },
    rollupOptions: { input: { index: path.join(import.meta.dirname, 'index.html'), render: path.join(import.meta.dirname, 'render.html') } },
  },
});
