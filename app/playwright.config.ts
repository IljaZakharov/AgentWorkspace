import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Isolated hub for browser E2E: a dedicated port + throwaway JSON DB so specs
// that drive the real room/API path (e.g. U07 room-owned voice replies) never
// touch a developer's live hub on 3456. The Vite dev server proxies /api + /ws
// to this hub via VITE_HUB_TARGET.
const HUB_PORT = process.env.E2E_HUB_PORT || '3457';
const HUB_TARGET = `http://127.0.0.1:${HUB_PORT}`;
const HUB_DB_PATH = path.join(os.tmpdir(), `voice-hub-e2e-${HUB_PORT}-${process.pid}.json`);

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node hub.js',
      cwd: path.resolve(__dirname, '..'),
      url: `${HUB_TARGET}/health`,
      reuseExistingServer: false,
      env: {
        PORT: HUB_PORT,
        LOCAL_DB_PATH: HUB_DB_PATH,
        // Strict auth so the negative-authz assertions are meaningful: a browser
        // key must not be silently promoted to agent powers.
        SINGLE_USER_DEV_MODE: '0',
      },
    },
    {
      command: 'npm run dev -- --host 127.0.0.1',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: !process.env.CI,
      env: {
        VITE_HUB_TARGET: HUB_TARGET,
      },
    },
  ],
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
