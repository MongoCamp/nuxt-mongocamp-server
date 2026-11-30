import { randomBytes } from 'node:crypto'
import type { CommandStartedEvent, Db } from 'mongodb'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { DeclaredCollection } from '../src/collections/declarations'
import { behavioursOf, defineMongocampCollection, indexesOf } from '../src/collections/declarations'
import { syncIndexes } from '../src/collections/index-sync'
import type { IndexDeclaration } from '../src/collections/indexes'

// 2.4.0 (plan 05 phase 2): the indexes of a declaration at the start — own indexes only, changed ones rebuilt, removed ones dropped

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'

describe('index sync', () => {
  let client: MongoClient
  let db: Db
  const commands: string[] = []
  const logged: string[] = []
  const logger = { info: (message: string) => logged.push(message), warn: (message: string) => logged.push(`warn ${message}`), error: () => {} }

  const declared = (name: string, indexes: IndexDeclaration[], flags: { owner?: boolean, softDelete?: boolean } = {}): DeclaredCollection => {
    const definition = defineMongocampCollection({ name, schema: z.looseObject({}), indexes, ...flags })
    const behaviours = behavioursOf(definition)
    return { definition, databaseName: db.databaseName, validation: 'warn', behaviours, indexes: indexesOf(definition, behaviours), refs: [] }
  }
  const stored = async (name: string) => Object.fromEntries((await db.collection(name).indexes()).map(index => [index.name, index]))

  beforeAll(async () => {
    client = new MongoClient(mongoUrl, { monitorCommands: true })
    client.on('commandStarted', (event: CommandStartedEvent) => commands.push(event.commandName))
    await client.connect()
    db = client.db(`mongocamp_unit_${randomBytes(4).toString('hex')}`)
  })

  beforeEach(() => {
    commands.length = 0
    logged.length = 0
  })

  afterAll(async () => {
    await db?.dropDatabase()
    await client?.close()
  })

  it('creates the declared indexes, also on a collection that does not exist yet', async () => {
    const result = await syncIndexes(db, declared('created', ['status', ['customerId', '-createdAt'], { fields: { number: 1 }, unique: true }, { fields: { text: 'text' } }, { fields: { expiresAt: 1 }, expireAfterSeconds: 3600 }]), logger)
    expect(result.created.sort()).toEqual(['mongocamp_idx_customerId_1_createdAt_-1', 'mongocamp_idx_expiresAt_1', 'mongocamp_idx_number_1', 'mongocamp_idx_status_1', 'mongocamp_idx_text_text'])
    const indexes = await stored('created')
    expect(indexes.mongocamp_idx_number_1).toMatchObject({ key: { number: 1 }, unique: true })
    expect(indexes.mongocamp_idx_expiresAt_1).toMatchObject({ expireAfterSeconds: 3600 })
    expect(indexes['mongocamp_idx_customerId_1_createdAt_-1']!.key).toEqual({ customerId: 1, createdAt: -1 })
  })

  it('changes nothing at the second start', async () => {
    const declaration = declared('again', ['status', { fields: { number: 1 }, unique: true }, { fields: { text: 'text' } }, { fields: { expiresAt: 1 }, expireAfterSeconds: 60 }], { owner: true, softDelete: true })
    await syncIndexes(db, declaration, logger)
    commands.length = 0
    const result = await syncIndexes(db, declaration, logger)
    expect(result).toMatchObject({ created: [], replaced: [], dropped: [], failed: [] })
    expect(result.unchanged).toHaveLength(5)
    expect(commands.filter(command => ['createIndexes', 'dropIndexes', 'collMod'].includes(command))).toEqual([])
  })

  it('rebuilds a changed index, changes TTL seconds in place, drops a removed own index', async () => {
    await syncIndexes(db, declared('changed', ['status', 'number', { fields: { expiresAt: 1 }, expireAfterSeconds: 60 }]), logger)
    commands.length = 0
    const result = await syncIndexes(db, declared('changed', [{ fields: { status: 1 }, unique: true, name: 'status_1' }, { fields: { expiresAt: 1 }, expireAfterSeconds: 120 }]), logger)
    expect(result.replaced.sort()).toEqual(['mongocamp_idx_expiresAt_1', 'mongocamp_idx_status_1'])
    expect(result.dropped).toEqual(['mongocamp_idx_number_1'])
    expect(commands).toContain('collMod')
    const indexes = await stored('changed')
    expect(indexes.mongocamp_idx_status_1).toMatchObject({ unique: true })
    expect(indexes.mongocamp_idx_expiresAt_1).toMatchObject({ expireAfterSeconds: 120 })
    expect(indexes.mongocamp_idx_number_1).toBeUndefined()
  })

  it('never touches an index made by hand', async () => {
    await db.collection('foreign').createIndex({ handmade: 1 }, { name: 'handmade_1' })
    const result = await syncIndexes(db, declared('foreign', ['status']), logger)
    expect(result.foreign).toEqual(['handmade_1'])
    expect(Object.keys(await stored('foreign')).sort()).toEqual(['_id_', 'handmade_1', 'mongocamp_idx_status_1'])
    expect(logged).toEqual(expect.arrayContaining([expect.stringContaining('not declared, left alone: handmade_1')]))
    // a declaration without indexes drops the own ones, still not the hand-made one
    await syncIndexes(db, declared('foreign', []), logger)
    expect(Object.keys(await stored('foreign')).sort()).toEqual(['_id_', 'handmade_1'])
  })

  it('logs an index that cannot be built and builds the others', async () => {
    await db.collection('duplicates').insertMany([{ number: 1 }, { number: 1 }])
    const result = await syncIndexes(db, declared('duplicates', [{ fields: { number: 1 }, unique: true }, 'status']), logger)
    expect(result.created).toEqual(['mongocamp_idx_status_1'])
    expect(result.failed).toEqual([{ name: 'mongocamp_idx_number_1', reason: expect.stringContaining('duplicate key') }])
    expect(logged).toEqual(expect.arrayContaining([expect.stringMatching(/^warn .*mongocamp_idx_number_1.*starts without it/)]))
  })

  it('makes a unique index of a soft-delete collection ignore deleted documents, and uses the owner index', async () => {
    await syncIndexes(db, declared('owned', [{ fields: { number: 1 }, unique: true }], { owner: true, softDelete: true }), logger)
    const orders = db.collection('owned')
    await orders.insertOne({ number: 7, owner: 'ann', deletedAt: new Date() })
    // the deleted document keeps its number, a new one may use it
    await orders.insertOne({ number: 7, owner: 'ann' })
    await expect(orders.insertOne({ number: 7, owner: 'bob' })).rejects.toThrow(/duplicate key/)
    const plan = await orders.find({ owner: 'ann' }).explain('queryPlanner')
    expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain('mongocamp_idx_owner_1')
  })
})
