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
    // with coverage on, also the main server of the global setup (3.0.0); without coverage the reporter does nothing
    reporters: ['default', './test/contract/setup/main-coverage.ts'],
    testTimeout: 20_000,
    hookTimeout: 30_000,
    // `pnpm test:contract:coverage`: the server code that the HTTP suite runs, in the test workers and (3.0.0) the main server of the
    // global setup (test/contract/setup/main-coverage.ts).
    coverage: {
      provider: 'v8',
      include: ['packages/server-core/src/**/*.ts'],
      exclude: ['packages/server-core/src/generated/**'],
      reporter: ['text-summary'],
      reportsDirectory: 'coverage-contract',
      // 3.0.0: measured with the main server and without a replica set (2026-12-04: 76/65.6/80.3/76.6), set a little below
      thresholds: { statements: 74, branches: 63, functions: 78, lines: 74 },
    },
  },
})
