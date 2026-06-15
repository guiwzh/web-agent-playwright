import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // 直接指向 shared 源码,Vite 用 esbuild 处理 TS,免去构建步骤
      '@web-agent/shared': path.resolve(here, '../../shared/src/index.ts'),
    },
  },
  server: {
    port: 5173,
    // dev 期把 /api、/sandbox 代理到后端,免 CORS、前端只管 /xxx
    proxy: {
      '/api': 'http://localhost:8787',
      '/sandbox': 'http://localhost:8787',
    },
  },
});
