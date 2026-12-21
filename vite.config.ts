/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { cpSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

/** Self-host the MediaPipe WASM runtime in production builds. */
function copyMediapipe(): Plugin {
  return {
    name: 'copy-mediapipe-wasm',
    apply: 'build',
    closeBundle() {
      const src = resolve('node_modules/@mediapipe/tasks-vision/wasm');
      const dst = resolve('dist/mediapipe');
      mkdirSync(dst, { recursive: true });
      for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm']) {
        try {
          cpSync(resolve(src, f), resolve(dst, f));
        } catch {
          /* optional file not shipped in this version */
        }
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [copyMediapipe()],
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
