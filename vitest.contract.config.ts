import { defineConfig } from 'vitest/config'

/**
 * HTTP contract suite. By default it starts the core in process against a fresh database on the local MongoDB (`MONGO_URL`,
 * `mongodb://localhost:27017`). Set `BASE_URL` (and `BASE_PREFIX`) to run it against an external server instead.
 */
export default defineConfig({
  test: {
    name: 'contract',
    include: ['test/contract/**/*.test.ts'],
    globalSetup: ['test/contract/setup/global.ts'],
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
})
