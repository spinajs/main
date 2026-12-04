import { defineConfig } from 'vitest/config';

// Each file runs a full `astro build` in a child process.
export default defineConfig({ test: { include: ['test/build/**/*.test.ts'], testTimeout: 300_000, hookTimeout: 300_000, fileParallelism: false } });
