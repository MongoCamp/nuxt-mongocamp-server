import { randomBytes } from 'node:crypto'
import { MongoServerError, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.3.0 (plan 04 phase 2): clients cannot write the fields of behaviours or protected fields; server code (before-hooks) can, a replace
// keeps the stored values, and the validator of MongoDB types the fields of behaviours

describe.runIf(isInProcess())('protected fields and fields of behaviours', () => {
  const collection = `protected_notes_${randomBytes(3).toString('hex')}`
  const documents = `/mongodb/collections/${collection}/documents`
  let server: ExtraServer
  let token: string

  const call = (method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const stored = (filter: Record<string, unknown>) => withDatabase(db => db.collection(collection).findOne(filter))

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([defineMongocampCollection({
      name: collection,
      schema: z.object({ _id: z.instanceof(ObjectId).optional(), text: z.string(), public: z.boolean().optional(), metaData: z.object({ tags: z.array(z.string()).optional() }).optional() }),
      timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy' },
      protectedFields: ['public'],
      validation: 'error',
    })]))
    // server code: a before-hook may set a protected field
    server.core.interceptors.on('document:beforeInsert', (event) => {
      for (const document of event.documents) {
        if (document.text === 'published') {
          document.public = true
        }
      }
    })
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(collection).drop().catch(() => false))
    await server?.close()
  })

  it('ignores protected fields and fields of behaviours that a client inserts', async () => {
    const response = await call('PUT', documents, { text: 'a', public: true, metaData: { tags: ['x'], created: { $date: '2000-01-01T00:00:00Z' }, createdBy: 'mallory' } })
    expect(response.status).toBe(200)
    const document = await stored({ text: 'a' })
    // the timestamps behaviour (phase 3) writes its own values, not the forged ones
    expect(document).toMatchObject({ text: 'a', metaData: { tags: ['x'], createdBy: adminCredentials.user } })
    expect(document).not.toHaveProperty('public')
    expect(document!.metaData.created.getFullYear()).toBeGreaterThan(2020)
  })

  it('lets a before-hook of the server set a protected field', async () => {
    expect((await call('PUT', documents, { text: 'published' })).status).toBe(200)
    expect(await stored({ text: 'published' })).toMatchObject({ public: true })
  })

  it('keeps the stored protected fields and fields of behaviours on a replace', async () => {
    const id = new ObjectId()
    const created = new Date('2026-01-01T00:00:00Z')
    await withDatabase(db => db.collection(collection).insertOne({ _id: id, text: 'r', public: true, metaData: { created, createdBy: 'alice', tags: [] } }))
    const response = await call('PATCH', `${documents}/${id.toHexString()}`, { text: 'r2', public: false, metaData: { tags: ['t'], createdBy: 'mallory' } })
    expect(response.status).toBe(200)
    expect(await stored({ _id: id })).toMatchObject({ _id: id, text: 'r2', public: true, metaData: { tags: ['t'], created, createdBy: 'alice' } })
  })

  it('keeps fields of behaviours when a partial update sets their parent object, and ignores updates of guarded fields', async () => {
    const id = new ObjectId()
    const created = new Date('2026-01-01T00:00:00Z')
    await withDatabase(db => db.collection(collection).insertOne({ _id: id, text: 'p', public: true, metaData: { created, createdBy: 'alice', tags: [] } }))
    expect((await call('PATCH', `${documents}/${id.toHexString()}/partial`, { metaData: { tags: ['new'], createdBy: 'mallory' } })).status).toBe(200)
    expect((await call('PATCH', `${documents}/${id.toHexString()}/partial`, { public: false })).status).toBe(200)
    expect(await stored({ _id: id })).toMatchObject({ _id: id, text: 'p', public: true, metaData: { created, createdBy: 'alice', tags: ['new'] } })
    const many = await call('PATCH', `${documents}/many/update`, { filter: { _id: { $oid: id.toHexString() } }, document: { public: false, text: 'p2' } })
    expect(many.status).toBe(200)
    expect(await stored({ _id: id })).toMatchObject({ text: 'p2', public: true })
  })

  it('makes MongoDB type the fields of behaviours', async () => {
    const refused = await withDatabase(db => db.collection(collection).insertOne({ text: 'x', metaData: { created: 'yesterday', tags: [] } })).catch(error => error)
    expect(refused).toBeInstanceOf(MongoServerError)
    expect(refused.code).toBe(121)
    await withDatabase(db => db.collection(collection).insertOne({ text: 'y', metaData: { created: new Date(), createdBy: 'script', tags: [] } }))
  })

  // 2.3.0 (plan 04 phase 13): what the clients need to know of the collection
  it('describes the declaration for the clients, 404 for a collection that is not declared', async () => {
    const response = await call('GET', `/mongodb/collections/${collection}/declaration`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      name: collection,
      database: server.core.context.database.db().databaseName,
      validation: 'error',
      systemFields: ['metaData.created', 'metaData.updated', 'metaData.createdBy'],
      protectedFields: ['public'],
      indexes: [], refs: [], referencedBy: [],
      timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy' },
    })
    const missing = await call('GET', `/mongodb/collections/${collection}_none/declaration`)
    expect(missing.status).toBe(404)
  })
})
