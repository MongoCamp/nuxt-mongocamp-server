import { ObjectId } from 'mongodb'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { InferDocument, InferDocumentInput } from '../src/collections/declarations'
import { collections, CollectionRegistry, declare, defineMongocampCollection } from '../src/collections/declarations'
import type { MongocampContext } from '../src/context'
import { WriteInterceptors } from '../src/events/interceptors'

// 2.3.0 (plan 03 phase 6): declared collections with a Standard Schema, registered by the feature collections([...])

const orders = defineMongocampCollection({
  name: 'orders',
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    customer: z.string(),
    qty: z.int().min(1).default(1),
    createdAt: z.date(),
  }),
})

/** The part of the context the declarations need: the default database is `main`. */
function context(): Pick<MongocampContext, 'database' | 'config' | 'collections' | 'interceptors' | 'logger'> {
  return {
    database: { db: (name?: string) => ({ databaseName: name ?? 'main' }) } as unknown as MongocampContext['database'],
    config: { string: () => 'mc_' } as unknown as MongocampContext['config'],
    collections: new CollectionRegistry(),
    interceptors: new WriteInterceptors(),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  }
}

describe('declared collections', () => {
  it('infer the type of the documents from the schema', () => {
    expectTypeOf<InferDocument<typeof orders>>().toEqualTypeOf<{ _id?: ObjectId | undefined, customer: string, qty: number, createdAt: Date }>()
    expectTypeOf<InferDocumentInput<typeof orders>>().toEqualTypeOf<{ _id?: ObjectId | undefined, customer: string, qty?: number | undefined, createdAt: Date }>()
  })

  it('refuse a declaration without name, with a database in the name, without Standard Schema or with an unknown mode', () => {
    const schema = z.object({})
    expect(() => defineMongocampCollection({ name: ' ', schema })).toThrow('needs a name')
    expect(() => defineMongocampCollection({ name: 'db:orders', schema, source: 'server/mongocamp/orders.ts' })).toThrow('(server/mongocamp/orders.ts)')
    expect(() => defineMongocampCollection({ name: 'orders', schema: { parse: () => ({}) } as never })).toThrow('no Standard Schema')
    expect(() => defineMongocampCollection({ name: 'orders', schema, validation: 'strict' as never })).toThrow('must be one of off, warn, error')
  })

  it('resolve the database and the default mode, and refuse names of the server', () => {
    const ctx = context()
    expect(declare(ctx, [orders, defineMongocampCollection({ name: 'events', database: 'logs', schema: z.object({}), validation: 'error' })]).map(entry => [entry.databaseName, entry.definition.name, entry.validation]))
      .toEqual([['main', 'orders', 'error'], ['logs', 'events', 'error']])
    expect(() => declare(ctx, [defineMongocampCollection({ name: 'mc_users', schema: z.object({}), source: 'users.ts' })])).toThrow(/mc_users[\s\S]*\(users\.ts\)/)
  })

  it('are found by database and name, also as the routes name them', () => {
    const ctx = context()
    ctx.collections.add(declare(ctx, [orders, defineMongocampCollection({ name: 'events', database: 'logs', schema: z.object({}) })]))
    expect(ctx.collections.size).toBe(2)
    expect(ctx.collections.find('main', 'orders')?.definition).toBe(orders)
    expect(ctx.collections.resolve(ctx, 'orders')?.definition).toBe(orders)
    expect(ctx.collections.resolve(ctx, 'main:orders')?.definition).toBe(orders)
    expect(ctx.collections.resolve(ctx, 'logs:events')?.databaseName).toBe('logs')
    expect(ctx.collections.resolve(ctx, 'events')).toBeUndefined()
    expect(ctx.collections.resolve(ctx, 'other:orders')).toBeUndefined()
  })

  it('list the references to a declaration, also from another database (2.6.0)', () => {
    const ctx = context()
    const schema = z.looseObject({})
    ctx.collections.add(declare(ctx, [
      defineMongocampCollection({ name: 'customers', schema }),
      defineMongocampCollection({ name: 'tags', schema }),
      defineMongocampCollection({ name: 'invoices', schema: z.object({ customerId: z.string(), tagIds: z.array(z.string()) }), refs: { customerId: 'customers', tagIds: 'tags' } }),
      defineMongocampCollection({ name: 'tickets', database: 'support', schema, refs: { buyer: { collection: 'main:customers', many: false }, watchers: { collection: 'customers', many: true } } }),
    ]))
    const customers = ctx.collections.resolve(ctx, 'customers')!
    expect(ctx.collections.referencesTo(ctx, customers)).toEqual([
      { collection: 'invoices', database: 'main', field: 'customerId', many: false },
      { collection: 'support:tickets', database: 'support', field: 'buyer', many: false },
      { collection: 'support:tickets', database: 'support', field: 'watchers', many: true },
    ])
    expect(ctx.collections.referencesTo(ctx, ctx.collections.resolve(ctx, 'support:tickets')!)).toEqual([])
    expect(ctx.collections.refFields(ctx, 'invoices')).toEqual(['customerId', 'tagIds'])
    expect(ctx.collections.refFields(ctx, 'unknown')).toEqual([])
  })

  it('refuse a collection that is declared twice, naming both sources, and add nothing then', () => {
    const ctx = context()
    const first = defineMongocampCollection({ name: 'orders', schema: z.object({}), source: 'a.ts' })
    const second = defineMongocampCollection({ name: 'orders', database: 'main', schema: z.object({}), source: 'b.ts' })
    expect(() => ctx.collections.add(declare(ctx, [first, second]))).toThrow('the collection main:orders is declared twice (a.ts and b.ts)')
    expect(ctx.collections.size).toBe(0)
    ctx.collections.add(declare(ctx, [first]))
    expect(() => ctx.collections.add(declare(ctx, [second]))).toThrow('(a.ts and b.ts)')
    expect(ctx.collections.size).toBe(1)
  })

  it('are registered by the feature and removed when it stops', async () => {
    const ctx = context()
    const feature = collections([orders])
    expect(feature.name).toBe('collections(orders)')
    const stop = await feature.setup(ctx as MongocampContext)
    expect(ctx.collections.find('main', 'orders')).toBeDefined()
    expect(ctx.interceptors.has('document:beforeInsert')).toBe(true)
    await stop()
    expect(ctx.collections.size).toBe(0)
    expect(ctx.interceptors.has('document:beforeInsert')).toBe(false)
  })
})
