import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { backfillEmbeddings, defineMongocampCollection, embeddingText } from '../src'
import { resolveBehaviours } from '../src/collections/behaviours'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 3.2.0 (plan 12 phase 32): the embedding behaviour — vectors kept in sync through the queue, unchanged text skipped, hidden from reads,
// failures retried, backfill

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

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/** A fake embedder: the vector is [length of the text, number of lines, 1]; it can fail on demand. */
const calls: string[][] = []
let failures = 0
const embed = (texts: string[]) => {
  calls.push(texts)
  if (failures > 0) {
    failures -= 1
    throw new Error('embedding service down')
  }
  return texts.map(text => [text.length, text.split('\n').length, 1])
}

const articles = defineMongocampCollection({
  name: 'articles',
  schema: z.object({ title: z.string(), body: z.string().optional(), tags: z.array(z.string()).default([]), views: z.number().default(0) }),
  embedding: { from: ['title', 'body', 'tags'], dimensions: 3, embed },
})

describe('embedding declarations', () => {
  it('are checked and join the text of the fields', () => {
    expect(() => resolveBehaviours({ embedding: { from: [], dimensions: 3, embed } })).toThrow(/at least one field/)
    expect(() => resolveBehaviours({ embedding: { from: ['a'], dimensions: 0, embed } })).toThrow(/dimensions/)
    expect(() => resolveBehaviours({ embedding: { from: ['a'], dimensions: 3, embed, model: 'x' } as never })).toThrow(/unknown options model/)
    const embedding = resolveBehaviours({ embedding: { from: ['title', 'meta.note', 'tags'], dimensions: 3, embed } }).embedding!
    expect(embedding).toMatchObject({ field: 'embedding', hashField: 'embeddingHash', batchSize: 64, readable: false })
    expect(embeddingText(embedding, { title: 'Hello', meta: { note: 'n' }, tags: ['a', 'b'] })).toBe('Hello\nn\na\nb')
  })
})

describe.runIf(await reachable())('embeddings', () => {
  let server: TestServer
  const stored = (id: unknown) => server.core.context.database.db().collection('articles').findOne({ _id: id as ObjectId })

  beforeAll(async () => {
    server = await createMongocampTestServer({ collections: [articles], config: { QUEUE_POLL_INTERVAL: 50 } })
  })
  afterAll(async () => {
    await server?.close()
  })

  it('embeds on insert through the queue, skips unchanged text, re-embeds a change, hides the vector', async () => {
    calls.length = 0
    const { insertedIds } = await (await server.admin.fetch('/mongodb/collections/articles/documents', { method: 'PUT', body: JSON.stringify({ title: 'Vectors', body: 'in MongoDB', embedding: [9, 9, 9] }) })).json() as { insertedIds: string[] }
    const id = new ObjectId(insertedIds[0])
    await until(async () => (await stored(id))?.embedding !== undefined)
    // the vector of the server, not the one the client sent
    expect((await stored(id))!.embedding).toEqual(['Vectors\nin MongoDB'.length, 2, 1])
    expect(calls).toEqual([['Vectors\nin MongoDB']])
    // hidden from reads
    const read = await (await server.admin.fetch(`/mongodb/collections/articles/documents/${id.toHexString()}`)).json() as Record<string, unknown>
    expect(read).not.toHaveProperty('embedding')
    expect(read).not.toHaveProperty('embeddingHash')

    // a field that is not embedded: no new call
    await server.admin.fetch(`/mongodb/collections/articles/documents/${id.toHexString()}/partial`, { method: 'PATCH', body: JSON.stringify({ $set: { views: 3 } }) })
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(calls).toHaveLength(1)
    // the title changes: embedded again
    await server.admin.fetch(`/mongodb/collections/articles/documents/${id.toHexString()}/partial`, { method: 'PATCH', body: JSON.stringify({ $set: { title: 'Vector search' } }) })
    await until(() => calls.length === 2)
    await until(async () => (await stored(id))!.embedding[0] === 'Vector search\nin MongoDB'.length)
    // the declaration answers what is embedded, not the function
    const declaration = await (await server.admin.fetch('/mongodb/collections/articles/declaration')).json() as { embedding: unknown }
    expect(declaration.embedding).toEqual({ from: ['title', 'body', 'tags'], field: 'embedding', dimensions: 3, readable: false })
  })

  it('retries when the embedding service fails', async () => {
    calls.length = 0
    failures = 1
    const { insertedIds } = await server.core.collection('articles', { user: 'system' }).insert({ title: 'Retried' })
    const id = new ObjectId(insertedIds![0])
    await until(async () => (await stored(id))?.embedding !== undefined)
    expect(calls).toHaveLength(2)
  })

  it('backfills documents stored before, only those without a vector of their text', async () => {
    const db = server.core.context.database.db()
    // written by another client before the declaration had embedding (valid for the validator of MongoDB)
    await db.collection('articles').insertMany([{ title: 'old one', tags: [], views: 0 }, { title: 'old two', body: '', tags: [], views: 0 }])
    calls.length = 0
    const embedded = await backfillEmbeddings(server.core.context, 'articles')
    expect(embedded).toBe(2)
    expect(calls.flat().sort()).toEqual(['old one', 'old two'])
    expect(await db.collection('articles').countDocuments({ embedding: { $exists: false } })).toBe(0)
    expect(await backfillEmbeddings(server.core.context, 'articles')).toBe(0)
  })
})
