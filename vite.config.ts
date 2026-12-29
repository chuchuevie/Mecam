import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';
let commit = 'uncommitted';
try { commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* no git */ }
export default defineConfig({
  base: './',
  define: { __BUILD_COMMIT__: JSON.stringify(commit), __PLAYER__: JSON.stringify(process.env.MECAM_PLAYER === '1'), __BUILD_TIME__: JSON.stringify(new Date().toISOString()) },
  server: { port: 5174, strictPort: true, host: '127.0.0.1' },
  preview: { port: 5174, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2022', sourcemap: process.env.MECAM_PLAYER !== '1', rollupOptions: { input: { main: 'index.html', ...(process.env.MECAM_PLAYER === '1' ? {} : { modelCheck: 'model-check.html' }) } } },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
