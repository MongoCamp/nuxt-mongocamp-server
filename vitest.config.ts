import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'packages/server-core/src/**/*.ts'],
      // generated from the OpenAPI spec (checked by codegen:check), and type-only files
      exclude: ['src/runtime/api/**', 'packages/server-core/src/generated/**', '**/*.d.ts', 'src/runtime/types/**'],
      reporter: ['text-summary', 'json-summary'],
      // the floor of `pnpm test:coverage` (unit + integration, plan 06): measured 2026-11-30 and set a little below, raised as tests come
      thresholds: { statements: 61, branches: 64, functions: 57, lines: 61 },
    },
    projects: [
      {
        test: {
          name: 'module',
          include: ['test/**/*.test.ts'],
          exclude: ['test/contract/**', 'test/e2e/**', 'test/browser/**', '**/node_modules/**'],
        },
      },
      {
        // a production build of a Nuxt app with the embedded server; needs the local MongoDB (plan 06)
        test: {
          name: 'e2e',
          include: ['test/e2e/**/*.test.ts'],
          testTimeout: 30_000,
          hookTimeout: 300_000,
        },
      },
      {
        test: {
          name: 'server-core',
          root: './packages/server-core',
          include: ['test/**/*.test.ts'],
        },
      },
    ],
  },
})
