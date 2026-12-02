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

  it('an empty key is no key: stored "" becomes null, the index stays unique and "" finds nobody', async () => {
    await holder.users.insertMany([
      { userId: 'a', apiKey: '', roles: [] },
      { userId: 'b', apiKey: '', roles: [] },
      { userId: 'c', apiKey: 'key-c', roles: [] },
    ])
    const warnings: string[] = []
    const logs: string[] = []
    await holder.createApiKeyIndex(message => warnings.push(message), message => logs.push(message))
    expect(warnings).toEqual([])
    expect(logs).toEqual(['2 users had an empty apiKey, stored as no key (null)'])
    expect(await indexNames()).toContain(ApiKeyIndex.uniqueName)
    expect(await holder.users.countDocuments({ apiKey: null })).toBe(2)
    expect(await holder.findUserByApiKeyOption('')).toBeUndefined()
    expect((await holder.findUserByApiKeyOption('key-c'))?.userId).toBe('c')

    // a second start has nothing left to clear
    await holder.createApiKeyIndex(message => warnings.push(message), message => logs.push(message))
    expect(logs).toHaveLength(1)
  })

  it('a database that already fell back to the non-unique index because of "" switches to the unique one', async () => {
    await holder.users.insertMany([{ userId: 'a', apiKey: '' }, { userId: 'b', apiKey: '' }])
    await holder.users.createIndex(ApiKeyIndex.key, { name: ApiKeyIndex.lookupName, partialFilterExpression: ApiKeyIndex.partialFilter })
    await holder.createApiKeyIndex(() => undefined, () => undefined)
    expect(await indexNames()).toContain(ApiKeyIndex.uniqueName)
    expect(await indexNames()).not.toContain(ApiKeyIndex.lookupName)
  })
})
