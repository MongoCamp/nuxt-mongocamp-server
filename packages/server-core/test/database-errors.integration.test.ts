import { randomBytes } from 'node:crypto'
import type { Db } from 'mongodb'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { toErrorResponse } from '../src/http/errors'

// the errors of a real database through the Node driver (the scenarios of mongocamp-server `tests/DatabaseErrorStatusSuite.scala`)

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const databaseName = `mongocamp_unit_${randomBytes(4).toString('hex')}`
const collectionName = 'errorStatus'

let client: MongoClient
let db: Db

async function responseOf(action: () => Promise<unknown>): Promise<{ status: number, code: string | null, message: string, body: string }> {
  try {
    await action()
  }
  catch (error) {
    const response = toErrorResponse(error, () => {})
    return {
      status: response.status,
      code: response.headers.get('x-error-code'),
      message: response.headers.get('x-error-message') ?? '',
      body: await response.text(),
    }
  }
  throw new Error('the action did not fail')
}

function assertNoInternalNames(result: { message: string, body: string }) {
  const text = result.message + result.body
  expect(text).not.toContain(collectionName)
  expect(text).not.toContain(databaseName)
  expect(text).not.toContain('same-id-secret')
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
}

beforeAll(async () => {
  client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 3000 })
  await client.connect()
  db = client.db(databaseName)
  await db.collection(collectionName).insertMany([{ a: 1, b: 'x' }, { a: 1, b: 'y' }])
})

afterAll(async () => {
  await db?.dropDatabase()
  await client?.close()
})

describe('database errors of a real database', () => {
  it('a unique index over duplicate data is a conflict without the internal names', async () => {
    const result = await responseOf(() => db.collection(collectionName).createIndex({ a: 1 }, { name: 'dupIdx', unique: true }))
    expect(result.status).toBe(409)
    expect(result.code).toBe('11000')
    assertNoInternalNames(result)
  })

  it('a duplicate id does not reveal the database, the collection or the values', async () => {
    await db.collection(collectionName).insertOne({ _id: 'same-id-secret' as never, a: 9 })
    const result = await responseOf(() => db.collection(collectionName).insertOne({ _id: 'same-id-secret' as never, a: 9 }))
    expect(result.status).toBe(409)
    expect(result.code).toBe('11000')
    assertNoInternalNames(result)
  })

  it('a duplicate id in a bulk insert is a conflict', async () => {
    const result = await responseOf(() => db.collection(collectionName).insertMany([{ _id: 'same-id-secret' as never }]))
    expect(result.status).toBe(409)
    assertNoInternalNames(result)
  })

  it('the index of the id cannot be dropped', async () => {
    const result = await responseOf(() => db.collection(collectionName).dropIndex('_id_'))
    expect(result.status).toBe(400)
    expect(result.code).toBe('72')
  })

  it('a missing index is not found', async () => {
    // dropIndex of a missing index succeeds on MongoDB 9.0; collMod still answers IndexNotFound on every version
    const result = await responseOf(() => db.command({ collMod: collectionName, index: { name: 'missing_1', hidden: true } }))
    expect(result.status).toBe(404)
    expect(result.code).toBe('27')
  })

  it.each([
    ['unknown stage', { $bogus: {} }],
    ['unwind without $', { $unwind: 'a' }],
    ['bucketAuto without groupBy', { $bucketAuto: { buckets: 2 } }],
    ['limit is not a number', { $limit: 'abc' }],
    ['group without _id', { $group: { n: { $sum: 1 } } }],
    ['unknown operator', { $match: { a: { $bogus: 1 } } }],
  ])('a pipeline that the database refuses is a bad request: %s', async (_name, stage) => {
    const result = await responseOf(() => db.collection(collectionName).aggregate([stage]).toArray())
    expect(result.status).toBe(400)
    expect(result.code).toMatch(/^\d+$/)
    expect(result.message.trim()).not.toBe('')
  })

  it('a document that the validator refuses is a bad request, also in a bulk write', async () => {
    await db.createCollection('validated', { validator: { $jsonSchema: { required: ['name'] } } })
    const single = await responseOf(() => db.collection('validated').insertOne({ other: 'secret-value-xyz' }))
    expect(single.status).toBe(400)
    expect(single.code).toBe('121')
    const bulk = await responseOf(() => db.collection('validated').insertMany([{ other: 'secret-value-xyz' }]))
    expect(bulk.status).toBe(400)
    expect(bulk.body).not.toContain('secret-value-xyz')
  })

  // 2.3.0: the fields that the validator refuses, in `issues`
  it('names the refused fields in issues, with the position of the document in a bulk write and for an operator update', async () => {
    await db.createCollection('validatedIssues', { validator: { $jsonSchema: { required: ['name'], properties: { qty: { bsonType: 'int', minimum: 1 } } } } })
    const single = await responseOf(() => db.collection('validatedIssues').insertOne({ qty: 0 }))
    expect(JSON.parse(single.body).issues).toEqual([
      { path: 'qty', message: 'minimum: comparison failed (expected minimum 1)' },
      { path: 'name', message: 'is required' },
    ])
    const bulk = await responseOf(() => db.collection('validatedIssues').insertMany([{ name: 'ok' }, { name: 'bad', qty: 'secret-value-xyz' }]))
    expect(JSON.parse(bulk.body).issues).toEqual([{ path: '[1].qty', message: 'bsonType: type did not match (expected bsonType int)' }])
    expect(bulk.body).not.toContain('secret-value-xyz')
    const update = await responseOf(() => db.collection('validatedIssues').updateOne({ name: 'ok' }, { $set: { qty: -5 } }))
    expect(update.status).toBe(400)
    expect(JSON.parse(update.body).issues).toEqual([{ path: 'qty', message: 'minimum: comparison failed (expected minimum 1)' }])
  })
})
