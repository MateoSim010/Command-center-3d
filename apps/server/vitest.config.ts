import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Load the developer's .env for TEST_DATABASE_URL; CI sets variables directly.
const envFile = new URL('../../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    // Integration tests share one database and truncate it; run files one at a time.
    fileParallelism: false,
  },
});
