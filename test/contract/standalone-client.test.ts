import { randomBytes } from 'node:crypto'
import { ObjectId as BsonObjectId } from 'bson'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection, defineMongocampView } from '@sfxcode/mongocamp-server-core'
import { createMongocampClient } from '../../packages/client/src'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { isInProcess, startExtraServer, withDatabase } from './setup/target'

// 2.10.0 (plan 10 phase 18): @sfxcode/mongocamp-client — the server from a script without Nuxt

describe.runIf(isInProcess())('framework-free client', () => {
  const suffix = randomBytes(3).toString('hex')
  const orders = `client_orders_${suffix}`
  let server: ExtraServer

  interface Order { _id: ObjectId, item: string, qty: number, at?: Date }

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([defineMongocampCollection({
      name: orders,
      schema: z.looseObject({ item: z.string(), qty: z.number() }),
      validation: 'error',
      views: { totals: defineMongocampView({ pipeline: () => [{ $group: { _id: '$item', qty: { $sum: '$qty' } } }, { $sort: { _id: 1 } }] }) },
    })]))
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(orders).drop().catch(() => false))
    await server?.close()
  })

  it('logs in, writes and reads typed documents with their BSON types', async () => {
    const client = createMongocampClient<{ [orders]: Order }>({ url: server.baseUrl })
    await client.login(adminCredentials.user, adminCredentials.password)
    const collection = client.collection(orders)
    const at = new Date('2026-12-03T10:00:00Z')
    const { insertedIds } = await collection.insert({ item: 'book', qty: 2, at })
    const id = insertedIds![0]!
    const found = await collection.findById(id)
    expect(found).toMatchObject({ item: 'book', qty: 2 })
    // decoded with bson (the dependency of the client), not with the driver
    expect(found!._id).toBeInstanceOf(BsonObjectId)
    expect(found!.at).toEqual(at)
    await collection.update(found!, { qty: 3 })
    expect((await collection.find({ filter: 'item:book' })).map(order => order.qty)).toEqual([3])
    expect(await collection.findById(new ObjectId())).toBeNull()
    await collection.insert({ item: 'pen', qty: 1 })
    expect(await collection.view('totals')).toEqual([{ _id: 'book', qty: 3 }, { _id: 'pen', qty: 1 }])
    await collection.remove(id)
    expect(await collection.findById(id)).toBeNull()
  })

  it('throws errors with status, code and issues', async () => {
    const client = createMongocampClient({ url: server.baseUrl })
    await client.login(adminCredentials.user, adminCredentials.password)
    const failure = await client.collection(orders).insert({ item: 'x', qty: 'many' }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ status: 400, code: 4010, issues: [expect.objectContaining({ path: 'qty' })] })
    const anonymous = createMongocampClient({ url: server.baseUrl })
    await expect(anonymous.collection(orders).find()).rejects.toMatchObject({ status: 401 })
  })

  it('sends batches', async () => {
    const client = createMongocampClient({ url: server.baseUrl })
    await client.login(adminCredentials.user, adminCredentials.password)
    const result = await client.batch([{ op: 'insert', collection: orders, document: { item: 'cup', qty: 1 } }, { op: 'insert', collection: orders, document: { item: '' } }], { atomic: false })
    expect(result.results.map(entry => entry.ok)).toEqual([true, false])
  })
})
