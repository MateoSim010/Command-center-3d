import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Every test runs real Git commands; on Windows runners each one is much slower.
    testTimeout: 30_000,
  },
});
