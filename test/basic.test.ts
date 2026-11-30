import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { setup, $fetch, useTestContext } from '@nuxt/test-utils/e2e'

/** Every file below a directory. */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}

describe('ssr', async () => {
  await setup({
    rootDir: fileURLToPath(new URL('./fixtures/basic', import.meta.url)),
  })

  it('renders the index page', async () => {
    // Get response to a server-rendered page with `$fetch`.
    const html = await $fetch('/')
    expect(html).toContain('<div>basic</div>')
  })

  // 2.5.0 (plan 06): with an external server the module adds no server config and bundles neither the core nor the MongoDB driver
  it('bundles neither the embedded server nor the driver with an external server', () => {
    const { nuxt } = useTestContext()
    expect(nuxt!.options.runtimeConfig.mongocampServer).toBeUndefined()
    const serverDir = join(nuxt!.options.nitro.output?.dir ?? join(nuxt!.options.rootDir, '.output'), 'server')
    const bundled = files(serverDir).filter(file => /\.m?js$/.test(file) && /class MongoClient|createMongocampServer/.test(readFileSync(file, 'utf8')))
    expect(bundled).toEqual([])
  })
})
