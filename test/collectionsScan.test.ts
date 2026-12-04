import { describe, expect, it } from 'vitest'
import { collectionDirs, collectionsServerTemplate, collectionsTypeTemplate, scanCollections } from '../src/collections-scan'
import { resolveServerOptions } from '../src/server-options'

// 2.3.0 (plan 03 phase 11): the declared collections of server/mongocamp/ of the application and its layers

describe('declared collections of the application', () => {
  it('are in server/<collectionsDir> of the application and of every layer, the application first', () => {
    const layers = [
      { config: { rootDir: '/app', srcDir: '/app', serverDir: '/app/server' } },
      { config: { rootDir: '/layer', srcDir: '/layer/src' } },
      { config: { rootDir: '/app', srcDir: '/app', serverDir: '/app/server' } },
    ]
    expect(collectionDirs(layers, 'mongocamp')).toEqual(['/app/server/mongocamp', '/layer/src/server/mongocamp'])
    expect(resolveServerOptions({ collectionsDir: '/data/collections/' }).collectionsDir).toBe('data/collections')
    expect(resolveServerOptions({ collectionsDir: ' ' }).collectionsDir).toBe('mongocamp')
  })

  it('are keyed by file name, the application wins over a layer, type declarations and _ files are left out', async () => {
    const listing: Record<string, string[]> = {
      // 3.0.0: _helpers.ts is a helper, no declaration
      '/app/server/mongocamp': ['/app/server/mongocamp/orders.ts', '/app/server/mongocamp/types.d.ts', '/app/server/mongocamp/_helpers.ts'],
      '/layer/server/mongocamp': ['/layer/server/mongocamp/orders.ts', '/layer/server/mongocamp/customers.mjs'],
    }
    const files = await scanCollections(Object.keys(listing), async dir => listing[dir] ?? [])
    expect(files).toEqual([
      { key: 'customers', path: '/layer/server/mongocamp/customers.mjs' },
      { key: 'orders', path: '/app/server/mongocamp/orders.ts' },
    ])
  })

  it('are imported by the virtual module with key and source', () => {
    expect(collectionsServerTemplate([{ key: 'orders', path: '/app/server/mongocamp/orders.ts' }, { key: 'customers', path: '/app/server/mongocamp/customers.ts' }], '/app')).toBe([
      'import collection0 from "/app/server/mongocamp/orders.ts"',
      'import collection1 from "/app/server/mongocamp/customers.ts"',
      '',
      'export const declarations = [',
      '  { key: "orders", source: "server/mongocamp/orders.ts", definition: collection0 },',
      '  { key: "customers", source: "server/mongocamp/customers.ts", definition: collection1 },',
      ']',
      '',
    ].join('\n'))
    expect(collectionsServerTemplate([], '/app')).toContain('export const declarations = [\n]')
  })

  it('are typed by the inferred type of their schema, relative to the types directory', () => {
    const types = collectionsTypeTemplate([{ key: 'orders', path: '/app/server/mongocamp/orders.ts' }, { key: 'events', path: '/layer/server/mongocamp/events.mjs' }], '/app/.nuxt/types')
    expect(types).toContain('    "orders": InferDocument<typeof import("../../server/mongocamp/orders").default>')
    expect(types).toContain('    "events": InferDocument<typeof import("../../../layer/server/mongocamp/events.mjs").default>')
    expect(types).toContain('    "orders": InferDocumentInput<typeof import("../../server/mongocamp/orders").default>')
    expect(types).toContain('    "orders": InferRefs<typeof import("../../server/mongocamp/orders").default>')
    expect(types).toContain('declare global {')
    expect(collectionsTypeTemplate([], '/app/.nuxt/types')).toContain('interface MongocampCollections {\n  }')
  })
})
