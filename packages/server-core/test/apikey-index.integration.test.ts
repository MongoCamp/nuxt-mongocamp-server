import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ApiKeyIndex, MongoAuthHolder } from '../src/auth/holder'
import { ConfigStore } from '../src/config/store'
import { MongocampDatabase } from '../src/database'

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const config = new ConfigStore({ env: { CONNECTION_DATABASE: `mongocamp_unit_${randomBytes(4).toString('hex')}` } })
const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
const holder = new MongoAuthHolder(database, config)

function stagesOf(plan: Record<string, unknown> | undefined): string[] {
  return plan ? [String(plan.stage), ...stagesOf(plan.inputStage as Record<string, unknown> | undefined)] : []
}

async function indexNames(): Promise<string[]> {
  return (await holder.users.indexes()).map(index => String(index.name))
}

beforeAll(async () => {
  await database.connect()
})

beforeEach(async () => {
  await holder.users.drop().catch(() => undefined)
})

afterAll(async () => {
  await database.db().dropDatabase()
  await database.close()
})

describe('api-key index', () => {
  it('is unique and partial on string values', async () => {
    await holder.createApiKeyIndex()
    const index = (await holder.users.indexes()).find(index => index.name === ApiKeyIndex.uniqueName)
    expect(index?.key).toEqual({ apiKey: 1 })
    expect(index?.unique).toBe(true)
    expect(index?.partialFilterExpression).toEqual({ apiKey: { $type: 'string' } })
  })

  it('allows many users without a key', async () => {
    await holder.createApiKeyIndex()
    await holder.users.insertMany([{ userId: 'a', apiKey: null }, { userId: 'b', apiKey: null }])
    expect(await holder.users.countDocuments()).toBe(2)
  })

  it('the lookup of a key uses the index', async () => {
    await holder.users.insertMany([{ userId: 'a', apiKey: null, roles: [] }, { userId: 'b', apiKey: 'key-b', roles: [] }])
    await holder.createApiKeyIndex()
    const explain = await holder.users.find({ apiKey: { $eq: 'key-b', $type: 'string' } }).explain()
    expect(stagesOf(explain.queryPlanner.winningPlan)).toContain('IXSCAN')
    expect((await holder.findUserByApiKeyOption('key-b'))?.userId).toBe('b')
    expect(await holder.findUserByApiKeyOption('unknown')).toBeUndefined()
  })

  it('users sharing a key get a non-unique index and a warning, and the next clean start switches to the unique one', async () => {
    await holder.users.insertMany([{ userId: 'a', apiKey: 'same' }, { userId: 'b', apiKey: 'same' }])
    const warnings: string[] = []
    await holder.createApiKeyIndex(message => warnings.push(message))
    expect(warnings).toHaveLength(1)
    expect(await indexNames()).toContain(ApiKeyIndex.lookupName)
    expect(await indexNames()).not.toContain(ApiKeyIndex.uniqueName)

    await holder.users.updateOne({ userId: 'b' }, { $set: { apiKey: 'other' } })
    await holder.createApiKeyIndex(message => warnings.push(message))
    expect(warnings).toHaveLength(1)
    expect(await indexNames()).toContain(ApiKeyIndex.uniqueName)
    expect(await indexNames()).not.toContain(ApiKeyIndex.lookupName)
  })
})
