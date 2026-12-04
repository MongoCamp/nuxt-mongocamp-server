import type { ObjectId } from 'mongodb'
import { MongoClient } from 'mongodb'
import { afterAll, describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import { defineMongocampCollection, defineMongocampSeed, runSeeds, seeds } from '../src'
import type { SeedDefinition } from '../src'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 2.11.0 (plan 11 phase 4): seeds — idempotent upserts by key through the API rules as system

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'

async function reachable(): Promise<boolean> {
  const client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 1000 })
  try {
    await client.connect()
    return true
  }
  catch {
    return false
  }
  finally {
    await client.close()
  }
}

const customers = defineMongocampCollection({
  name: 'customers',
  schema: z.object({ email: z.string(), name: z.string(), tier: z.enum(['basic', 'gold']).default('basic') }),
  validation: 'error',
  timestamps: true,
  versioned: true,
})

describe('seed definitions', () => {
  it('are typed by the declaration and checked', () => {
    const seed = defineMongocampSeed({ collection: customers, key: ['email'], documents: [{ email: 'ada@example.com', name: 'Ada' }] })
    expectTypeOf(seed).toEqualTypeOf<SeedDefinition<{ email: string, name: string, tier?: 'basic' | 'gold' | undefined, _id?: ObjectId, createdAt?: Date, updatedAt?: Date, _v?: number }>>()
    // @ts-expect-error a field the schema does not have
    defineMongocampSeed({ collection: customers, key: ['email'], documents: [{ email: 'x', name: 'X', age: 3 }] })
    expect(() => defineMongocampSeed({ collection: 'customers', key: [], documents: [] })).toThrow(/key fields/)
  })
})

describe.runIf(await reachable())('seeds', () => {
  let server: TestServer | undefined

  afterAll(async () => {
    await server?.close()
  })

  it('inserts once, changes nothing on a second run, updates what differs', async () => {
    const seed = defineMongocampSeed({
      collection: customers,
      key: ['email'],
      documents: [{ email: 'ada@example.com', name: 'Ada' }, { email: 'bob@example.com', name: 'Bob', tier: 'gold' }],
    })
    server = await createMongocampTestServer({ collections: [customers], seeds: [seed] })
    const stored = await server.core.collection<{ email: string, tier: string, createdAt: Date, updatedAt: Date, _v: number }>('customers', { user: 'system' }).find({ sort: ['email'] })
    expect(stored.map(document => [document.email, document.tier, document._v])).toEqual([['ada@example.com', 'basic', 0], ['bob@example.com', 'gold', 0]])
    expect(stored[0]!.createdAt).toBeInstanceOf(Date)

    expect(await runSeeds(server.core.context, [seed])).toEqual([{ collection: 'customers', inserted: 0, updated: 0, unchanged: 2 }])
    const again = await server.core.collection<{ updatedAt: Date, _v: number }>('customers', { user: 'system' }).find({ sort: ['email'] })
    expect(again.map(document => document._v)).toEqual([0, 0])

    const changed = defineMongocampSeed({ collection: customers, key: ['email'], documents: () => [{ email: 'ada@example.com', name: 'Ada Lovelace' }] })
    expect(await runSeeds(server.core.context, [changed])).toEqual([{ collection: 'customers', inserted: 0, updated: 1, unchanged: 0 }])
    expect(await server.core.collection('customers', { user: 'system' }).count({ name: 'Ada Lovelace', _v: 1 })).toBe(1)
  })

  it('fails clearly on an invalid document and on a key without its field', async () => {
    const invalid = defineMongocampSeed({ collection: 'customers', key: ['email'], documents: [{ email: 'eve@example.com', tier: 'platinum' }], source: 'server/mongocamp/seeds/customers.ts' })
    await expect(runSeeds(server!.core.context, [invalid])).rejects.toThrow(/the seed of customers failed at document 0: .*schema.*\(server\/mongocamp\/seeds\/customers.ts\)/)
    const keyless = defineMongocampSeed({ collection: 'customers', key: ['email'], documents: [{ name: 'Nobody' }] })
    await expect(runSeeds(server!.core.context, [keyless])).rejects.toThrow(/has no key field email/)
  })

  it('runs at the start only with SEED_ON_START', async () => {
    const seed = defineMongocampSeed({ collection: 'notes', key: ['slug'], documents: [{ slug: 'welcome', text: 'hi' }] })
    await server!.core.use(seeds([seed]))
    expect(await server!.core.collection('notes', { user: 'system' }).count()).toBe(0)
    const seeded = await createMongocampTestServer({ config: { SEED_ON_START: true } })
    try {
      await seeded.core.use(seeds([seed]))
      expect(await seeded.core.collection('notes', { user: 'system' }).count({ slug: 'welcome' })).toBe(1)
    }
    finally {
      await seeded.close()
    }
  })
})
