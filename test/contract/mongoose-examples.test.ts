import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { InferDocument } from '@sfxcode/mongocamp-server-core'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.3.0 (plan 04 phase 14): the declaration of docs/guide/coming-from-mongoose.md, as it is there, and what the page promises of it.
// Keep both in sync: a change of the page's example belongs here too.

const orders = (name: string) => defineMongocampCollection({
  name,
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    customer: z.string().min(1),
    qty: z.int().min(1).default(1),
    status: z.enum(['open', 'done']).default('open'),
  }),
  validation: 'error',
  timestamps: { createdBy: true, updatedBy: true },
  owner: { read: 'all' },
  softDelete: true,
  versioned: true,
  audit: true,
})

describe.runIf(isInProcess())('the example of "Coming from Mongoose"', () => {
  const name = `mongoose_orders_${randomBytes(3).toString('hex')}`
  const documents = `/mongodb/collections/${name}/documents`
  let server: ExtraServer
  let token: string
  const call = (method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([orders(name)]))
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(name).drop().catch(() => false))
    await server?.close()
  })

  it('types an order with the fields of the behaviours that nobody added to the schema', () => {
    type Order = InferDocument<ReturnType<typeof orders>>
    expectTypeOf<Order>().toEqualTypeOf<{
      _id?: ObjectId | undefined
      customer: string
      qty: number
      status: 'open' | 'done'
      createdAt: Date
      updatedAt: Date
      createdBy: string
      updatedBy: string
      deletedAt?: Date
      _v: number
    }>()
  })

  it('validates, writes the system fields, refuses an outdated version and keeps the history', async () => {
    expect((await call('PUT', documents, { customer: '' })).status).toBe(400)
    const id = (await (await call('PUT', documents, { customer: 'Ada', _v: 9, createdBy: 'mallory' })).json()).insertedIds[0] as string
    const order = await (await call('GET', `${documents}/${id}`)).json()
    expect(order).toMatchObject({ customer: 'Ada', qty: 1, status: 'open', _v: 0, createdBy: adminCredentials.user })
    // what orders.update(order, { status: 'done' }) sends
    expect((await call('PATCH', `${documents}/${id}/partial`, { status: 'done', _v: order._v })).status).toBe(200)
    const conflict = await call('PATCH', `${documents}/${id}/partial`, { status: 'open', _v: order._v })
    expect(conflict.status).toBe(409)
    expect((await conflict.json()).current).toMatchObject({ status: 'done', _v: 1 })
    expect((await call('DELETE', `${documents}/${id}`)).status).toBe(200)
    expect((await call('GET', `${documents}/${id}`)).status).toBe(404)
    expect((await call('POST', `${documents}/${id}/restore`)).status).toBe(200)
    for (let attempt = 0; attempt < 50; attempt++) {
      const history = await (await call('GET', `${documents}/${id}/history`)).json()
      if (history.length >= 4) {
        expect(history.map((entry: { operation: string }) => entry.operation)).toEqual(['restore', 'softDelete', 'update', 'insert'])
        return
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('the history is incomplete')
  })
})

// the ownership example of docs/server/declared-collections.md: a valid declaration with the types it promises
describe('the ownership example of "Declared Collections"', () => {
  it('declares without error and types the metadata as nested object', () => {
    const _notes = defineMongocampCollection({
      name: 'notes',
      schema: z.object({
        _id: z.instanceof(ObjectId).optional(),
        text: z.string(),
        sharedWith: z.array(z.string()).default([]),
        approved: z.boolean().optional(),
        metaData: z.object({ tags: z.array(z.string()).optional() }).optional(),
      }),
      validation: 'error',
      timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy', updatedBy: 'metaData.updatedBy' },
      owner: { read: ({ user }) => ({ $or: [{ 'metaData.createdBy': user.userId }, { sharedWith: user.userId }] }) },
      versioned: { mode: 'timestamp' },
      protectedFields: ['approved'],
    })
    expectTypeOf<InferDocument<typeof _notes>['metaData']>().toEqualTypeOf<{ tags?: string[] | undefined, created: Date, updated: Date, createdBy: string, updatedBy: string }>()
  })
})

// 2.4.0 (plan 05 phase 9): indexes, refs and expand of the README and of "Declared Collections", as they are there
describe.runIf(isInProcess())('the indexes and relations example', () => {
  const suffix = randomBytes(3).toString('hex')
  const name = `mongoose_rel_orders_${suffix}`
  const customersName = `mongoose_rel_customers_${suffix}`
  let server: ExtraServer
  let token: string

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([
      defineMongocampCollection({ name: customersName, schema: z.object({ _id: z.instanceof(ObjectId).optional(), name: z.string() }) }),
      defineMongocampCollection({
        name,
        schema: z.object({
          _id: z.instanceof(ObjectId).optional(),
          number: z.int(),
          status: z.enum(['open', 'done']).default('open'),
          customerId: z.instanceof(ObjectId),
          createdAt: z.date().optional(),
        }),
        indexes: ['status', ['customerId', '-createdAt'], { fields: { number: 1 }, unique: true }],
        refs: { customerId: customersName },
      }),
    ]))
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      await db.collection(name).drop().catch(() => false)
      await db.collection(customersName).drop().catch(() => false)
    })
    await server?.close()
  })

  it('creates the declared indexes at the start', async () => {
    const names = (await withDatabase(db => db.collection(name).indexes())).map(index => index.name)
    expect(names).toEqual(expect.arrayContaining(['mongocamp_idx_status_1', 'mongocamp_idx_customerId_1_createdAt_-1', 'mongocamp_idx_number_1']))
  })

  it('inserts in server code and expands the customer on the client route', async () => {
    const system = server.core.collection(name, { user: 'system' })
    const customerId = new ObjectId((await server.core.collection(customersName, { user: 'system' }).insert({ name: 'Ada' })).insertedIds![0]!)
    await system.insert({ number: 1, customerId })
    await expect(system.insert({ number: 1, customerId })).rejects.toThrow()
    const response = await fetch(`${server.baseUrl}/mongodb/collections/${name}/documents?expand=customerId`, { headers: bearer(token) })
    const [order] = await response.json() as Array<{ customerId: { name: string } | null }>
    expect(order!.customerId).toMatchObject({ name: 'Ada' })
  })
})
