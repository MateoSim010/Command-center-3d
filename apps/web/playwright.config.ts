import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const envFile = new URL('../../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL must be set for end-to-end tests');

/**
 * End-to-end tests run their own server (port 3101) and web dev server (port 5174)
 * against TEST_DATABASE_URL, so they never touch development data or reuse a dev server.
 * The database is reset in global-setup.ts.
 */
const API_PORT = 3101;
const WEB_PORT = 5174;
/** A local stand-in for the Anthropic API (packages/ai/src/testing/serve.ts): no network, no cost. */
const MOCK_ANTHROPIC_PORT = 3199;
const E2E_ANTHROPIC_KEY = 'sk-ant-e2e-test-key';
/** A local stand-in for Ollama (packages/ai/src/testing/serve-ollama.ts). */
const MOCK_OLLAMA_PORT = 3198;
/** A local stand-in for the web: search results and pages (packages/ai/src/testing/serve-web.ts). */
const MOCK_WEB_PORT = 3197;
process.env.E2E_OLLAMA_URL = `http://127.0.0.1:${MOCK_OLLAMA_PORT}`;
// Fresh per run (e2e data is throwaway). Set in process.env so test workers inherit it:
// the restart test starts its own server, which must decrypt the same stored keys.
process.env.E2E_MASTER_KEY ??= randomBytes(32).toString('base64');
process.env.E2E_ANTHROPIC_BASE_URL = `http://127.0.0.1:${MOCK_ANTHROPIC_PORT}`;
// Backups of the throwaway e2e database go to a throwaway folder, never the home folder.
process.env.E2E_BACKUP_DIR ??= join(tmpdir(), `acc-e2e-backups-${randomBytes(4).toString('hex')}`);

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL: `http://127.0.0.1:${WEB_PORT}`, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm --filter @acc/ai mock',
      port: MOCK_ANTHROPIC_PORT,
      reuseExistingServer: false,
      cwd: '../..',
      env: {
        MOCK_ANTHROPIC_PORT: String(MOCK_ANTHROPIC_PORT),
        MOCK_ANTHROPIC_KEYS: E2E_ANTHROPIC_KEY,
        MOCK_WEB_URL: `http://127.0.0.1:${MOCK_WEB_PORT}`,
      },
    },
    {
      command: 'pnpm --filter @acc/ai mock:web',
      url: `http://127.0.0.1:${MOCK_WEB_PORT}/search?format=json&q=up`,
      reuseExistingServer: false,
      cwd: '../..',
      env: { MOCK_WEB_PORT: String(MOCK_WEB_PORT) },
    },
    {
      command: 'pnpm --filter @acc/ai mock:ollama',
      url: `http://127.0.0.1:${MOCK_OLLAMA_PORT}/api/version`,
      reuseExistingServer: false,
      cwd: '../..',
      env: { MOCK_OLLAMA_PORT: String(MOCK_OLLAMA_PORT) },
    },
    {
      command: 'pnpm --filter @acc/server start',
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      reuseExistingServer: false,
      cwd: '../..',
      env: {
        DATABASE_URL: testDatabaseUrl,
        PORT: String(API_PORT),
        WEB_ORIGIN: `http://127.0.0.1:${WEB_PORT}`,
        LOG_LEVEL: 'warn',
        AUTH_RATE_LIMIT_MAX: '1000',
        MASTER_KEY: process.env.E2E_MASTER_KEY,
        BACKUP_DIR: process.env.E2E_BACKUP_DIR,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${MOCK_ANTHROPIC_PORT}`,
        // Only for the stand-in web: research refuses private addresses otherwise.
        RESEARCH_ALLOW_HOSTS: `127.0.0.1:${MOCK_WEB_PORT}`,
      },
    },
    {
      // Its own port; --bypass-lock lets it run next to a developer's dev server.
      command: 'pnpm --filter @acc/web exec vite --bypass-lock',
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      cwd: '../..',
      env: { VITE_PORT: String(WEB_PORT), VITE_API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}` },
    },
  ],
});
