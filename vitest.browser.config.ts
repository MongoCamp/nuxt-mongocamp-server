import { defineConfig } from 'vitest/config'

/**
 * Browser suite (3.0.0, plan 12 phase 2): Playwright (Chromium) against a production build of the embedded fixture. Separate from
 * `pnpm test` because it needs a browser: `pnpm exec playwright-core install chromium` once, then `pnpm test:browser`.
 */
export default defineConfig({
  test: {
    name: 'browser',
    include: ['test/browser/**/*.browser.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 300_000,
  },
})
