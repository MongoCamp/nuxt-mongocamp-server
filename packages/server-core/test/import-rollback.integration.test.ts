import { randomBytes } from 'node:crypto'
import type { Collection, Document } from 'mongodb'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BatchSize, importStream, MaxLineBytes } from '../src/documents/import'
import { MongocampError } from '../src/http/errors'

// 2.0.0: an aborted import stores nothing (compensation), on a standalone server and, with MONGO_RS_URL, on a replica set

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const replicaSetUrl = process.env.MONGO_RS_URL
const databaseName = () => `mongocamp_unit_${randomBytes(4).toString('hex')}`

/** A body that sends `lines` and then, if `tail` is given, more bytes than the limit allows. */
function body(lines: string[], tail?: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const chunks = [`${lines.join('\n')}\n`, ...(tail === undefined ? [] : [tail])]
  return new ReadableStream({
    pull(controller) {
      const next = chunks.shift()
      if (next === undefined) {
        controller.close()
      }
      else {
        controller.enqueue(encoder.encode(next))
      }
    },
  })
}

const lines = (count: number, prefix = 'doc') => Array.from({ length: count }, (_, index) => JSON.stringify({ name: `${prefix}${index}` }))
const limitAfter = (text: string[]) => Buffer.byteLength(`${text.join('\n')}\n`) + 100

async function aborted(run: Promise<unknown>): Promise<MongocampError> {
  try {
    await run
  }
  catch (error) {
    return error as MongocampError
  }
  throw new Error('the import was not aborted')
}

function suite(name: string, url: string | undefined) {
  describe.runIf(url !== undefined)(name, () => {
    let client: MongoClient
    let collection: Collection<Document>
    const database = databaseName()
    const run = (stream: ReadableStream<Uint8Array>, maxBytes: number) => importStream(collection, stream, maxBytes)

    beforeAll(async () => {
      client = new MongoClient(url!)
      await client.connect()
    })

    afterAll(async () => {
      await client?.db(database).dropDatabase()
      await client?.close()
    })

    it('stores nothing when the body grows over the limit after several batches', async () => {
      collection = client.db(database).collection('tooBig')
      await collection.insertOne({ _id: 'keep' as never, name: 'before' })
      const text = [...lines(2500), JSON.stringify({ _id: 'keep', name: 'duplicate' })]
      const error = await aborted(run(body(text, 'x'.repeat(500)), limitAfter(text)))
      expect(error.status).toBe(413)
      // two full batches were stored before the body grew over the limit
      expect(error.additionalInfo).toBe('the import was rolled back, the 2000 documents stored before were deleted')
      // only the document that was there before the import
      expect(await collection.find().toArray()).toEqual([{ _id: 'keep', name: 'before' }])
    })

    it('stores nothing when a line is too long', async () => {
      collection = client.db(database).collection('longLine')
      const error = await aborted(run(body(lines(1500), 'y'.repeat(MaxLineBytes + 10)), Number.MAX_SAFE_INTEGER))
      expect(error.status).toBe(400)
      expect(await collection.countDocuments()).toBe(0)
    })

    it('keeps the valid lines of a complete import, lines that cannot be stored are reported', async () => {
      collection = client.db(database).collection('complete')
      await collection.insertOne({ _id: 'taken' as never })
      const state = await run(body([...lines(1200), 'not json', JSON.stringify({ _id: 'taken' })]), Number.MAX_SAFE_INTEGER)
      expect([state.read, state.inserted, state.failed]).toEqual([1202, 1200, 2])
      expect(await collection.countDocuments()).toBe(1201)
    })

    // 2.3.0 (plan 03 phase 3): the before-hooks of the server see the valid documents of each batch
    it('hands every batch to the before-hook once and stores its changes', async () => {
      collection = client.db(database).collection('beforeBatch')
      const sizes: number[] = []
      const text = [...lines(BatchSize * 2 + 500), 'not json']
      const state = await importStream(collection, body(text), limitAfter(text), async (documents) => {
        sizes.push(documents.length)
        return documents.map(document => ({ ...document, batch: sizes.length }))
      })
      expect(sizes).toEqual([BatchSize, BatchSize, 500])
      expect(state.response).toMatchObject({ inserted: BatchSize * 2 + 500, failed: 1 })
      expect(await collection.countDocuments({ batch: 3 })).toBe(500)
    })

    it('rolls back the stored batches when the before-hook refuses a later batch', async () => {
      collection = client.db(database).collection('beforeBatchRefused')
      let calls = 0
      const text = lines(BatchSize * 2 + 10)
      const error = await aborted(importStream(collection, body(text), limitAfter(text), async (documents) => {
        if (++calls === 2) {
          throw new MongocampError('refused by a hook', 422)
        }
        return documents
      }))
      expect(error.status).toBe(422)
      expect(error.additionalInfo).toContain('rolled back')
      expect(await collection.countDocuments()).toBe(0)
    })
  })
}

suite('aborted import on a standalone server', mongoUrl)
suite('aborted import on a replica set (MONGO_RS_URL)', replicaSetUrl)
