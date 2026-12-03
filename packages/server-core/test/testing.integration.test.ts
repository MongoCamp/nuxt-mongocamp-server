import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { defineMongocampCollection } from '../src'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 2.10.0 (plan 10 phase 15): the test helpers for applications — a server on a new database, static users, seed, cleanup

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

describe.runIf(await reachable())('createMongocampTestServer', () => {
  let server: TestServer | undefined

  afterAll(async () => {
    await server?.close()
  })

  it('starts on a fresh database with declarations, seed and users, and drops it on close', async () => {
    const notes = defineMongocampCollection({ name: 'notes', schema: z.looseObject({ _id: z.instanceof(ObjectId).optional(), text: z.string() }), owner: true, validation: 'error' })
    server = await createMongocampTestServer({
      collections: [notes],
      users: [{ id: 'ann', roles: ['writer'] }, { id: 'bob', roles: ['writer'] }],
      roles: [{ name: 'writer', isAdmin: false, collectionGrants: [{ name: 'notes', read: true, write: true, administrate: false, grantType: 'COLLECTION' }] }],
      seed: { notes: [{ text: 'seeded', owner: 'ann' }] },
    })
    expect(server.database).toMatch(/^mongocamp_test_[0-9a-f]{12}$/)

    const ann = await server.as('ann')
    const bob = await server.as('bob')
    expect((await ann.fetch('/mongodb/collections/notes/documents', { method: 'PUT', body: JSON.stringify({ text: 'by ann' }) })).status).toBe(200)
    expect((await ann.fetch('/mongodb/collections/notes/documents', { method: 'PUT', body: JSON.stringify({ text: '' }) })).status).toBe(200)
    expect((await bob.fetch('/mongodb/collections/notes/documents', { method: 'PUT', body: JSON.stringify({ wrong: 1 }) })).status).toBe(400)
    // the owner scope of the declaration, for each user
    const texts = async (client: typeof ann) => ((await (await client.fetch('/mongodb/collections/notes/documents')).json()) as Array<{ text: string }>).map(note => note.text).sort()
    expect(await texts(ann)).toEqual(['', 'by ann', 'seeded'])
    expect(await texts(bob)).toEqual([])
    expect((await bob.collection('notes').find()).length).toBe(0)
    expect(await server.admin.collection('notes').count()).toBe(3)
    await expect(server.as('nobody')).rejects.toThrow(/no test user nobody/)

    const name = server.database
    await server.close()
    server = undefined
    const client = new MongoClient(mongoUrl)
    try {
      const databases = (await client.db().admin().listDatabases()).databases.map(database => database.name)
      expect(databases).not.toContain(name)
    }
    finally {
      await client.close()
    }
  })
})
