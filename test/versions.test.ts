import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// the core and the standalone server are released with the main package and carry its version (`pnpm sync-versions`)
const versionOf = (path: string) => (JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')) as { version: string }).version

describe('versions of the workspace', () => {
  it.each(['packages/server-core/package.json', 'apps/server/package.json', 'docs/package.json'])('%s has the version of the main package', (path) => {
    expect(versionOf(path)).toBe(versionOf('package.json'))
  })
})
