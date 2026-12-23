import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { buildLabel, showBuildLabel } from './scripts/build-label.mjs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const label = buildLabel(version, import.meta.dirname);
export default defineConfig({
  root: 'web',
  plugins: [{ name: 'texloom-build-label', transformIndexHtml: html => showBuildLabel(html, label) }],
  clearScreen: false,
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022' },
  worker: { format: 'es' },
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
});
