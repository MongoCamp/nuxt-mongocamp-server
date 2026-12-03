import { randomBytes } from 'node:crypto'
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import type { ExtraServer } from './setup/target'
import { isInProcess, startExtraServer } from './setup/target'

// 2.10.0 (plan 10 phase 9): server.transaction() — all or nothing with the rules of the API, events after the commit. Needs a replica
// set: MONGO_RS_URL (e.g. mongodb://127.0.0.1:27018/?replicaSet=rs0); without one only the 501 of a standalone server is checked.

const replicaSetUrl = process.env.MONGO_RS_URL

describe.runIf(isInProcess() && replicaSetUrl !== undefined)('transactions (replica set)', () => {
  const suffix = randomBytes(3).toString('hex')
  const orders = `tx_orders_${suffix}`
  const stock = `tx_stock_${suffix}`
  let server: ExtraServer
  let client: MongoClient
  const events: string[] = []

  const count = (name: string, filter = {}) => client.db(server.core.context.database.db().databaseName).collection(name).countDocuments(filter)
  const auditCount = () => client.db(server.core.context.database.db().databaseName).collection('mc_audit').countDocuments({ collection: orders })

  beforeAll(async () => {
    server = await startExtraServer({ CONNECTION_DATABASE: `mongocamp_tx_${suffix}` }, { featureSwitches: false, connectionUri: replicaSetUrl })
    await server.core.use(collections([
      defineMongocampCollection({ name: orders, schema: z.looseObject({ item: z.string(), qty: z.number().int().min(1) }), validation: 'error', audit: true, timestamps: true }),
      defineMongocampCollection({ name: stock, schema: z.looseObject({ item: z.string(), count: z.number() }), versioned: true }),
    ]))
    // create the collections before the transactions (a collection cannot be created implicitly in every server version)
    client = new MongoClient(replicaSetUrl!)
    await client.connect()
    const db = client.db(server.core.context.database.db().databaseName)
    await db.createCollection(orders).catch(() => undefined)
    await db.collection(stock).insertOne({ _id: new ObjectId(), item: 'book', count: 5, _v: 0 })
    server.core.events.on('document:create', (event) => {
      events.push(`create:${event.collectionName}`)
    })
    server.core.events.on('document:update', (event) => {
      events.push(`update:${event.collectionName}`)
    })
  })

  afterAll(async () => {
    await client?.db(server.core.context.database.db().databaseName).dropDatabase().catch(() => undefined)
    await client?.close()
    await server?.close()
  })

  it('commits several writes, with behaviours, and publishes the events after the commit', async () => {
    events.length = 0
    const result = await server.core.transaction(async (tx) => {
      const book = await tx.collection<{ _id: ObjectId, count: number, _v: number }>(stock, { user: 'system' }).find({ filter: { item: 'book' } })
      await tx.collection(orders, { user: 'system' }).insert({ item: 'book', qty: 1 })
      await tx.collection(stock, { user: 'system' }).update(book[0]!, { count: book[0]!.count - 1 })
      // reads inside the transaction see its own writes
      expect(await tx.collection(orders, { user: 'system' }).count({ item: 'book' })).toBe(1)
      expect(events).toEqual([])
      return 'done'
    })
    expect(result).toBe('done')
    expect(await count(orders, { item: 'book' })).toBe(1)
    expect(await count(stock, { count: 4, _v: 1 })).toBe(1)
    // the bus delivers asynchronously
    await expect.poll(() => [...events].sort()).toEqual([`create:${orders}`, `update:${stock}`])
    await expect.poll(auditCount).toBe(1)
  })

  it('rolls everything back when the body throws, and publishes nothing', async () => {
    events.length = 0
    await expect(server.core.transaction(async (tx) => {
      await tx.collection(orders, { user: 'system' }).insert({ item: 'pen', qty: 2 })
      await tx.collection(stock, { user: 'system' }).updateMany({ item: 'book' }, { count: 0 })
      // refused by the schema (qty min 1): the whole transaction is aborted
      await tx.collection(orders, { user: 'system' }).insert({ item: 'pen', qty: 0 })
    })).rejects.toMatchObject({ status: 400 })
    expect(await count(orders, { item: 'pen' })).toBe(0)
    expect(await count(stock, { count: 0 })).toBe(0)
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(events).toEqual([])
    expect(await auditCount()).toBe(1)
  })
})

describe.runIf(isInProcess())('transactions (standalone server)', () => {
  it('answers 501 without a replica set instead of writing without transaction', async () => {
    const server = await startExtraServer({}, { featureSwitches: false })
    try {
      if (await server.core.context.database.supportsTransactions()) {
        return // the contract database is a replica set here
      }
      await expect(server.core.transaction(async () => 'never')).rejects.toMatchObject({ status: 501, code: 5012 })
    }
    finally {
      await server.close()
    }
  })
})
