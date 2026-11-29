import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    globals: false,
    restoreMocks: true,
    clearMocks: true,
    testTimeout: 60000,
    hookTimeout: 60000,
    fileParallelism: false,
  },
});
