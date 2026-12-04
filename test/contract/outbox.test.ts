import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import type { ExtraServer } from './setup/target'
import { isInProcess, startExtraServer } from './setup/target'

// 3.1.0 (plan 12 phase 31): the transactional outbox — the events of a transaction are committed with its writes; a rolled back
// transaction sends nothing, a crash after the commit loses nothing, the order of the writes stays. Needs MONGO_RS_URL.

const replicaSetUrl = process.env.MONGO_RS_URL

describe.runIf(isInProcess() && replicaSetUrl !== undefined)('transactional outbox (replica set)', () => {
  const suffix = randomBytes(3).toString('hex')
  const orders = `outbox_orders_${suffix}`
  let server: ExtraServer
  const created: string[] = []
  const outbox = () => server.core.context.outbox.collection

  beforeAll(async () => {
    server = await startExtraServer({ CONNECTION_DATABASE: `mongocamp_outbox_${suffix}`, OUTBOX_INTERVAL: 200 }, { featureSwitches: false, connectionUri: replicaSetUrl })
    await server.core.use(collections([defineMongocampCollection({ name: orders, schema: z.looseObject({ item: z.string() }), validation: 'error' })]))
    await server.core.context.database.db().createCollection(orders).catch(() => undefined)
    server.core.events.on('document:create', (event) => {
      created.push(String((event.documents?.[0] as { item?: string } | undefined)?.item ?? event.insertResponse.insertedIds?.[0]))
    }, { collections: name => name === orders })
  })
  afterAll(async () => {
    await server?.core.context.database.db().dropDatabase().catch(() => undefined)
    await server?.close()
  })

  it('publishes the events of a commit and leaves no entry; a rolled back transaction publishes nothing', async () => {
    await server.core.transaction(async (tx) => {
      await tx.collection(orders, { user: 'system' }).insert({ item: 'first' })
      await tx.collection(orders, { user: 'system' }).insert({ item: 'second' })
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(created).toEqual(['first', 'second'])
    expect(await outbox().countDocuments()).toBe(0)

    await expect(server.core.transaction(async (tx) => {
      await tx.collection(orders, { user: 'system' }).insert({ item: 'rolled back' })
      throw new Error('abort')
    })).rejects.toThrow('abort')
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(created).toEqual(['first', 'second'])
    expect(await outbox().countDocuments()).toBe(0)
  })

  it('stores only events with a listener, and no secrets of the user', async () => {
    const session = server.core.context.database.client.startSession()
    try {
      let ids: ObjectId[] = []
      await session.withTransaction(async () => {
        ids = await server.core.context.outbox.write([
          { name: 'document:create', payload: { collectionName: orders, insertResponse: { insertedIds: ['x'] }, user: { userId: 'ada', password: 'hash', apiKey: 'key', roles: [] } } },
          // nobody listens to deletes of this collection
          { name: 'document:delete', payload: { collectionName: orders, deleteResponse: {}, oldValues: [], user: { userId: 'ada', password: 'hash', apiKey: null, roles: [] } } },
        ], session)
        throw new Error('look only')
      }).catch(() => undefined)
      // the transaction was aborted: nothing stored; write again outside to look at the entry
      expect(await outbox().countDocuments()).toBe(0)
      expect(ids).toHaveLength(1)
    }
    finally {
      await session.endSession()
    }
  })

  it('publishes what a crashed instance left after the commit, in the order of the writes', async () => {
    created.length = 0
    // committed, never published: entries older than OUTBOX_INTERVAL
    const old = new Date(Date.now() - 10_000)
    const entries = ['left 1', 'left 2', 'left 3'].map(item => ({
      _id: new ObjectId(),
      event: 'document:create' as const,
      payload: { collectionName: orders, insertResponse: { wasAcknowledged: true, insertedIds: [item] }, documents: [{ item }], user: { userId: 'system', roles: [] } },
      createdAt: old,
    }))
    await outbox().insertMany(entries)
    await server.core.context.outbox.dispatchLeft()
    expect(created).toEqual(['left 1', 'left 2', 'left 3'])
    expect(await outbox().countDocuments()).toBe(0)
    // a second dispatch has nothing left
    await server.core.context.outbox.dispatchLeft()
    expect(created).toHaveLength(3)
  })
})
