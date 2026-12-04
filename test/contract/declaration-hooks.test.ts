import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection, MongocampError } from '@sfxcode/mongocamp-server-core'
import type { StaticServer } from './setup/static-server'
import { startStaticServer } from './setup/static-server'
import { isInProcess } from './setup/target'

// 3.0.0 (plan 12 phase 14): hooks in the declaration, typed by the schema; they change and refuse writes and scope reads

const seen: string[] = []

const orders = defineMongocampCollection({
  name: 'hooked_orders',
  schema: z.object({ customer: z.string().min(1), qty: z.int().min(1), note: z.string().optional() }),
  timestamps: true,
  owner: { read: 'all' },
  hooks: {
    beforeInsert(order, { user, index }) {
      expectTypeOf(order.customer).toEqualTypeOf<string>()
      // before validation and behaviours: no createdAt yet, the trimmed customer is what gets validated
      seen.push(`insert ${index} createdAt=${'createdAt' in order}`)
      order.customer = order.customer.trim()
      if (order.qty > 100) {
        throw MongocampError.badRequest(`${user.userId} may not order more than 100`)
      }
    },
    beforeReplace(order) {
      return { ...order, note: 'replaced' }
    },
    beforeUpdate(update) {
      return { ...update, $set: { ...(update.$set as Record<string, unknown> | undefined), note: 'updated' } }
    },
    beforeDelete({ isAdmin }) {
      if (!isAdmin) {
        throw MongocampError.forbidden('only administrators delete orders')
      }
    },
    beforeRead({ operation }) {
      // lists hide the cancelled orders, a get by id still finds them
      return operation === 'list' ? { customer: { $ne: 'cancelled' } } : undefined
    },
  },
})

describe.runIf(isInProcess())('hooks in the declaration', () => {
  let server: StaticServer
  const documents = '/mongodb/collections/hooked_orders/documents'

  beforeAll(async () => {
    server = await startStaticServer('hooks')
    await server.core.use(collections([orders]))
  })
  afterAll(async () => {
    await server?.close()
  })

  it('changes a document before validation and behaviours, refuses by throwing', async () => {
    const ann = await server.token('ann')
    const created = await server.call(ann, 'PUT', documents, { customer: '  Ada  ', qty: 2 })
    expect(created.status).toBe(200)
    expect(seen).toEqual(['insert 0 createdAt=false'])
    const [stored] = await (await server.call(ann, 'GET', documents)).json() as Array<{ customer: string, owner: string, createdAt: unknown }>
    expect(stored).toMatchObject({ customer: 'Ada', owner: 'ann' })
    expect(stored!.createdAt).toBeDefined()
    // trimmed to empty: the validation after the hook refuses it
    expect((await server.call(ann, 'PUT', documents, { customer: '   ', qty: 1 })).status).toBe(400)
    const refused = await server.call(ann, 'PUT', documents, { customer: 'Bob', qty: 500 })
    expect(refused.status).toBe(400)
    expect((await refused.json() as { msg: string }).msg).toBe('ann may not order more than 100')
  })

  it('answers a new document or update, vetoes deletes, scopes reads', async () => {
    const ann = await server.token('ann')
    const admin = await server.token('admin')
    const [first] = await (await server.call(ann, 'GET', documents)).json() as Array<{ _id: { $oid: string } }>
    const id = first!._id.$oid
    expect((await server.call(ann, 'PATCH', `${documents}/${id}`, { customer: 'Ada', qty: 3 })).status).toBe(200)
    expect(await (await server.call(ann, 'GET', `${documents}/${id}`)).json()).toMatchObject({ qty: 3, note: 'replaced' })
    expect((await server.call(ann, 'PATCH', `${documents}/${id}/partial`, { $set: { qty: 4 } })).status).toBe(200)
    expect(await (await server.call(ann, 'GET', `${documents}/${id}`)).json()).toMatchObject({ qty: 4, note: 'updated' })
    expect((await server.call(ann, 'PATCH', `${documents}/${id}/partial`, { $set: { customer: 'cancelled' } })).status).toBe(200)
    expect(await (await server.call(ann, 'GET', documents)).json()).toEqual([])
    expect((await server.call(ann, 'GET', `${documents}/${id}`)).status).toBe(200)
    expect((await server.call(ann, 'DELETE', `${documents}/${id}`)).status).toBe(403)
    expect((await server.call(admin, 'DELETE', `${documents}/${id}`)).status).toBe(200)
  })
})
