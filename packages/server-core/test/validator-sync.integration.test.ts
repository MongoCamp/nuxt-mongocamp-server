import { randomBytes } from 'node:crypto'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { CommandStartedEvent, Db } from 'mongodb'
import { MongoClient, MongoServerError } from 'mongodb'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { DeclaredCollection, ValidationMode } from '../src/collections/declarations'
import { defineMongocampCollection } from '../src/collections/declarations'
import { validatorOf } from '../src/collections/mongo-jsonschema'
import { sameValidator, syncValidator } from '../src/collections/validator-sync'
import { orderSchemas } from './fixtures/order-schemas'

// 2.3.0 (plan 03 phase 9): the validator of a declared collection is set at the start, only when it differs, and never for mode off

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'

describe('validator sync', () => {
  let client: MongoClient
  let db: Db
  const commands: string[] = []
  const logged: string[] = []
  const logger = { info: (message: string) => logged.push(`info ${message}`), warn: (message: string) => logged.push(`warn ${message}`), error: () => {} }

  const declared = (name: string, validation: ValidationMode, schema: StandardSchemaV1 = orderSchemas.zod): DeclaredCollection =>
    ({ definition: defineMongocampCollection({ name, schema, validation }), databaseName: db.databaseName, validation })
  const options = async (name: string) => (await db.listCollections({ name }, { nameOnly: false }).toArray())[0]?.options ?? {}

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

  it('creates a missing collection with the validator, moderate level and the mode as action', async () => {
    const result = await syncValidator(db, declared('created', 'error'), logger)
    expect(result).toMatchObject({ action: 'created', warnings: [] })
    const created = await options('created')
    expect(created).toMatchObject({ validationLevel: 'moderate', validationAction: 'error' })
    expect(sameValidator(created.validator, { $jsonSchema: validatorOf(declared('x', 'error').definition).jsonSchema })).toBe(true)
    expect(logged).toEqual([expect.stringContaining('validator of')])
  })

  it('changes nothing at the second start (no collMod)', async () => {
    await syncValidator(db, declared('again', 'warn'), logger)
    commands.length = 0
    expect((await syncValidator(db, declared('again', 'warn'), logger)).action).toBe('unchanged')
    expect(commands).not.toContain('collMod')
    expect(commands).not.toContain('create')
    expect(logged.filter(line => line.includes('again'))).toHaveLength(1)
  })

  it('replaces a validator changed outside the declaration and reports the drift; a changed mode is no drift', async () => {
    await syncValidator(db, declared('drifted', 'warn'), logger)
    await db.command({ collMod: 'drifted', validator: { $jsonSchema: { required: ['other'] } } })
    logged.length = 0
    const replaced = await syncValidator(db, declared('drifted', 'warn'), logger)
    expect(replaced.action).toBe('replaced')
    expect(replaced.warnings).toEqual([expect.stringContaining('changed outside the declaration')])
    expect(commands).toContain('collMod')
    const changedMode = await syncValidator(db, declared('drifted', 'error'), logger)
    expect(changedMode).toMatchObject({ action: 'replaced', warnings: [] })
    expect((await options('drifted')).validationAction).toBe('error')
  })

  it('never touches a collection in mode off', async () => {
    await db.createCollection('manual', { validator: { $jsonSchema: { required: ['own'] } } })
    commands.length = 0
    expect((await syncValidator(db, declared('manual', 'off'), logger)).action).toBe('skipped')
    expect(commands).toEqual([])
    expect((await options('manual')).validator).toEqual({ $jsonSchema: { required: ['own'] } })
  })

  it('skips a schema without JSON Schema and fails on a view, with warnings', async () => {
    const noJson = { '~standard': { version: 1 as const, vendor: 'custom', validate: (value: unknown) => ({ value }) } }
    const skipped = await syncValidator(db, declared('nojson', 'error', noJson), logger)
    expect(skipped).toMatchObject({ action: 'skipped', warnings: [expect.stringContaining('no JSON Schema export')] })
    await db.createCollection('aview', { viewOn: 'created', pipeline: [] })
    expect((await syncValidator(db, declared('aview', 'error'), logger))).toMatchObject({ action: 'failed', warnings: [expect.stringContaining('view')] })
    expect(logged.filter(line => line.startsWith('warn'))).toHaveLength(2)
  })

  it('makes MongoDB refuse invalid documents of other clients in mode error and accept them in warn', async () => {
    const schema = z.object({ name: z.string() })
    await syncValidator(db, declared('strict', 'error', schema), logger)
    await syncValidator(db, declared('lenient', 'warn', schema), logger)
    const refused = await db.collection('strict').insertOne({ name: 1 }).catch(error => error)
    expect(refused).toBeInstanceOf(MongoServerError)
    expect(refused.code).toBe(121)
    await db.collection('lenient').insertOne({ name: 1 })
    expect(await db.collection('lenient').countDocuments()).toBe(1)
  })

  it('fails without the right to change the collection, without throwing', async () => {
    const unauthorized = new MongoServerError({ ok: 0, code: 13, codeName: 'Unauthorized', errmsg: 'not authorized to execute command listCollections' })
    const failing = { databaseName: db.databaseName, listCollections: () => ({ toArray: () => Promise.reject(unauthorized) }) } as unknown as Db
    const result = await syncValidator(failing, declared('secured', 'error'), logger)
    expect(result).toMatchObject({ action: 'failed', warnings: [expect.stringContaining('not authorized')] })
  })
})
