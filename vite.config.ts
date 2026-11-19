import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: 'web',
  plugins: [react(), tailwindcss()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: 5180,
    strictPort: true,
    proxy: Object.fromEntries(['/api', '/llms.txt'].map((path) => [path, `http://127.0.0.1:${process.env.APP_PORT || 8787}`])),
  },
  test: { root: '.', include: ['shared/**/*.test.ts', 'server/**/*.test.ts'] },
});
