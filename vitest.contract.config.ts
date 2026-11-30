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
    // `pnpm test:contract:coverage`: the server code that the HTTP suite runs. Only the servers in the test workers are measured (the
    // main server of the global setup runs in another process), so the numbers are below what the suite really covers.
    coverage: {
      provider: 'v8',
      include: ['packages/server-core/src/**/*.ts'],
      exclude: ['packages/server-core/src/generated/**'],
      reporter: ['text-summary'],
      reportsDirectory: 'coverage-contract',
      // measured without a replica set (2026-11-30) and set a little below
      thresholds: { statements: 65, branches: 51, functions: 70, lines: 65 },
    },
  },
})
