import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'module',
          include: ['test/**/*.test.ts'],
          exclude: ['test/contract/**', '**/node_modules/**'],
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
