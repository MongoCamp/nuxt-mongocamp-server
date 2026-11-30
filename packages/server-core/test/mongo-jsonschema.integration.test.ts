import { randomBytes } from 'node:crypto'
import type { Db } from 'mongodb'
import { Long, MongoClient, MongoServerError, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { defineMongocampCollection, validateDocument } from '../src/collections/declarations'
import { validatorOf } from '../src/collections/mongo-jsonschema'
import { orderSchemas } from './fixtures/order-schemas'

// 2.3.0 (plan 03 phase 8): MongoDB accepts the converted validators, they let the valid orders in (as the API and as the schema write them)
// and refuse invalid ones

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'

describe.each(Object.entries(orderSchemas))('the converted validator of the %s order', (library, schema) => {
  let client: MongoClient
  let db: Db
  const definition = defineMongocampCollection({ name: `orders_${library}`, schema, validation: 'error' })
  const order = () => ({
    customer: 'c',
    qty: 2,
    price: 9.5,
    status: 'open',
    createdAt: new Date(),
    items: [{ sku: 's', n: 3 }],
    note: null,
    kind: 'order',
    address: { zip: '12345' },
    ref: 'r-1',
  })

  beforeAll(async () => {
    client = new MongoClient(mongoUrl)
    await client.connect()
    db = client.db(`mongocamp_unit_${randomBytes(4).toString('hex')}`)
    const { jsonSchema } = validatorOf(definition)
    // MongoDB refuses a validator it does not understand at createCollection
    await db.createCollection(definition.name, { validator: { $jsonSchema: jsonSchema }, validationAction: 'error' })
  })

  afterAll(async () => {
    await db?.dropDatabase()
    await client?.close()
  })

  it('lets in an order as the schema returns it (numbers written by the driver) and as the API stores it (whole numbers as long)', async () => {
    const validated = await validateDocument({ definition, databaseName: db.databaseName, validation: 'error', behaviours: { protectedFields: [] }, indexes: [], refs: [] }, { _id: new ObjectId(), ...order() })
    if (validated.issues !== undefined) {
      throw new Error(`the order is not valid: ${JSON.stringify(validated.issues)}`)
    }
    await db.collection(definition.name).insertOne(validated.document)
    await db.collection(definition.name).insertOne({ ...order(), qty: Long.fromNumber(2), items: [{ sku: 's', n: Long.fromNumber(3) }], ref: Long.fromNumber(7) })
    // a whole number outside int32 is written as double by the driver
    await db.collection(definition.name).insertOne({ ...order(), qty: 3_000_000_000 })
  })

  it.each([
    ['a missing field', { customer: undefined }, 'customer'],
    ['a fraction for a whole number', { qty: 1.5 }, 'qty'],
    ['a date as text', { createdAt: '2026-01-01' }, 'createdAt'],
    ['a value outside the enum', { status: 'lost' }, 'status'],
    ['a wrong nested pattern', { address: { zip: 'abc' } }, 'address'],
    ['a wrong item', { items: [{ sku: 1, n: 1 }] }, 'items'],
    ['a text as id', { _id: 'not-an-object-id' }, '_id'],
  ])('refuses %s', async (_name, change, field) => {
    // a field set to undefined is left out
    const document = Object.fromEntries(Object.entries({ ...order(), ...change }).filter(([, value]) => value !== undefined))
    const error = await db.collection(definition.name).insertOne(document).catch(caught => caught)
    expect(error).toBeInstanceOf(MongoServerError)
    expect(error.code).toBe(121)
    expect(JSON.stringify(error.errInfo)).toContain(field)
  })
})
