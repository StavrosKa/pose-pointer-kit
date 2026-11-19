import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));

// The demo page lives in demo/, the vendored MediaPipe files in public/mediapipe/.
// Both the dev server and `vite preview` listen on 127.0.0.1:5199 only.
export default defineConfig({
  root: path.join(here, 'demo'),
  publicDir: path.join(here, 'public'),
  base: './',
  build: { outDir: path.join(here, 'dist'), emptyOutDir: true },
  server: { host: '127.0.0.1', port: 5199, strictPort: true, fs: { allow: [here] } },
  preview: { host: '127.0.0.1', port: 5199, strictPort: true },
});
