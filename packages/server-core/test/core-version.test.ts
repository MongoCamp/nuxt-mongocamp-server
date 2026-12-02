import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CoreVersion } from '../src/generated/core-version'

// 2.8.0: GET /version answers the version of the core from a generated source file (scripts/sync-versions.mjs writes it on release)
describe('the version of the core', () => {
  it('is the one of the package', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string, version: string }
    expect(CoreVersion).toEqual({ name: manifest.name, version: manifest.version })
  })
})
