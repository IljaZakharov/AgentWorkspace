import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const hubTarget = process.env.VITE_HUB_TARGET || 'http://127.0.0.1:3456';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': hubTarget,
      '/ws': {
        target: hubTarget.replace(/^http/, 'ws'),
        ws: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    globals: true,
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      // U03: conservative app-wide thresholds. Set below current suite
      // coverage (stmts/lines ~73, branch ~67, funcs ~60) with margin so
      // app:coverage (and gate:release) fail on real regressions without
      // being brittle. Raise per-module as high-value modules are hardened.
      thresholds: {
        statements: 65,
        branches: 60,
        functions: 50,
        lines: 65,
      },
    },
  },
});
