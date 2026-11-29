import { randomBytes } from 'node:crypto'
import { Long, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ResponseError } from '../../src/runtime/api'
import { adminCredentials } from './setup/seed'
import { apis, isInProcess, loginToken, request, bearer, withDatabase } from './setup/target'

// 2.3.0 (plan 03 phase 10): a $jsonSchema validator made of a sample of the documents, through the generated client

describe.runIf(isInProcess())('suggested validator', () => {
  const collection = `suggested_${randomBytes(3).toString('hex')}`
  let token: string
  const seeded = Array.from({ length: 50 }, (_, index) => ({
    _id: new ObjectId(),
    name: `n${index}`,
    qty: index % 2 === 0 ? Long.fromNumber(index) : index,
    at: new Date(2026, 0, index + 1),
    items: [{ sku: `s${index}`, n: index }],
    ...(index % 5 === 0 ? { note: null } : { note: 'x' }),
    ...(index % 10 === 0 ? { rare: true } : {}),
  }))

  beforeAll(async () => {
    await withDatabase(db => db.collection(collection).insertMany(seeded))
    token = await loginToken(adminCredentials)
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(collection).drop().catch(() => false))
  })

  it('answers a validator for the seeded documents', async () => {
    const suggestion = await apis({ accessToken: token }).collectionApi.getSuggestedValidator({ collectionName: collection })
    expect(suggestion).toMatchObject({ count: 50, sample: 50, warnings: [] })
    expect(suggestion.validator).toMatchObject({
      $jsonSchema: {
        bsonType: 'object',
        properties: { name: { bsonType: 'string' }, qty: { bsonType: ['int', 'long'] }, at: { bsonType: 'date' }, note: { bsonType: ['null', 'string'] }, rare: { bsonType: 'bool' } },
        required: ['_id', 'at', 'items', 'name', 'note', 'qty'],
      },
    })
    const lower = await apis({ accessToken: token }).collectionApi.getSuggestedValidator({ collectionName: collection, requiredThreshold: 0.1 })
    expect((lower.validator as { $jsonSchema: { required: string[] } }).$jsonSchema.required).toContain('rare')
  })

  it('can be applied to the collection, every seeded document still matches it', async () => {
    const { validator } = await apis({ accessToken: token }).collectionApi.getSuggestedValidator({ collectionName: collection })
    const response = await request(`/mongodb/collections/${collection}/options`, {
      method: 'PATCH',
      headers: { ...bearer(token), 'content-type': 'application/json' },
      body: JSON.stringify({ validator, validationAction: 'error' }),
    })
    expect(response.status).toBe(200)
    const matching = await withDatabase(db => db.collection(collection).countDocuments({ $jsonSchema: (validator as { $jsonSchema: object }).$jsonSchema }))
    expect(matching).toBe(50)
    const refused = await withDatabase(db => db.collection(collection).insertOne({ name: 5 })).catch(error => error)
    expect(refused.code).toBe(121)
  })

  it('answers 404 for a missing collection and 400 for an invalid threshold', async () => {
    const missing = await apis({ accessToken: token }).collectionApi.getSuggestedValidator({ collectionName: `${collection}_missing` }).catch(error => error)
    expect(missing).toBeInstanceOf(ResponseError)
    expect(missing.response.status).toBe(404)
    const invalid = await request(`/mongodb/collections/${collection}/schema/validator?requiredThreshold=2`, { headers: bearer(token) })
    expect(invalid.status).toBe(400)
  })
})
