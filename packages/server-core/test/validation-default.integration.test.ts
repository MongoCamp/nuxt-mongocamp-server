import { MongoClient } from 'mongodb'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '../src'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 3.0.0 (plan 12 phase 9): validation 'error' by default, 'warn' keeps 2.x; the start reports stored documents that do not match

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

const schema = z.object({ title: z.string(), qty: z.int().min(1) })

describe.runIf(await reachable())('the 3.0 validation default', () => {
  let server: TestServer | undefined

  afterAll(async () => {
    await server?.close()
  })

  it('refuses invalid documents without validation, warns about stored ones at the start; warn keeps 2.x', async () => {
    server = await createMongocampTestServer({})
    const db = server.core.context.database.db()
    await db.collection('items').insertMany([{ title: 'ok', qty: 2 }, { title: 'bad', qty: 0 }, { qty: 'x' }])
    const warn = vi.spyOn(server.core.context.logger, 'warn')
    await server.core.use(collections([defineMongocampCollection({ name: 'items', schema })]))
    const reported = warn.mock.calls.map(call => String(call[0])).filter(message => message.includes('sampled documents'))
    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain('2 of 3 sampled documents')
    expect(reported[0]).toContain(':items')

    const refused = await server.admin.fetch('/mongodb/collections/items/documents', { method: 'PUT', body: JSON.stringify({ title: 'new', qty: 0 }) })
    expect(refused.status).toBe(400)

    warn.mockClear()
    await server.core.use(collections([defineMongocampCollection({ name: 'legacy', schema, validation: 'warn' })]))
    await db.collection('legacy').insertOne({ qty: 'x' })
    expect(warn.mock.calls.some(call => String(call[0]).includes('sampled documents'))).toBe(false)
    const written = await server.admin.fetch('/mongodb/collections/legacy/documents', { method: 'PUT', body: JSON.stringify({ title: 'new', qty: 0 }) })
    expect(written.status).toBe(200)
  })
})
