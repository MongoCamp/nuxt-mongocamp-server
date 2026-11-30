import { randomBytes } from 'node:crypto'
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection, purgeIndexName, syncPurgeIndex } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, target, withDatabase } from './setup/target'

// 2.3.0 (plan 04 phase 6): soft delete — deletes set deletedAt, every read hides deleted documents, administrators see them with
// withDeleted, restore brings them back, purgeAfterDays removes them for good

describe.runIf(isInProcess())('behaviour softDelete', () => {
  const suffix = randomBytes(3).toString('hex')
  const collection = `soft_orders_${suffix}`
  const base = `/mongodb/collections/${collection}`
  const writer = { user: `soft_writer_${suffix}`, password: 'soft-writer-password' }
  const role = `soft_role_${suffix}`
  let server: ExtraServer
  let adminToken: string
  let writerToken: string

  const call = (token: string, method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const stored = (filter: Record<string, unknown>) => withDatabase(db => db.collection(collection).findOne(filter))
  const insert = async (name: string): Promise<string> => {
    const response = await call(adminToken, 'PUT', `${base}/documents`, { name })
    return (await response.json()).insertedIds[0] as string
  }

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([defineMongocampCollection({
      name: collection,
      schema: z.object({ _id: z.instanceof(ObjectId).optional(), name: z.string() }),
      softDelete: { purgeAfterDays: 30 },
      timestamps: true,
      validation: 'error',
    })]))
    adminToken = await loginToken(adminCredentials, server.baseUrl)
    // a user with read and write, but without the administrate grant of the collection
    expect((await call(adminToken, 'PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: [{ name: collection, read: true, write: true, administrate: false, grantType: 'COLLECTION' }] })).status).toBe(200)
    expect((await call(adminToken, 'PUT', '/admin/users', { userId: writer.user, password: writer.password, roles: [role] })).status).toBe(200)
    writerToken = await loginToken(writer, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(collection).drop().catch(() => false))
    await call(adminToken, 'DELETE', `/admin/users/${writer.user}`).catch(() => undefined)
    await call(adminToken, 'DELETE', `/admin/roles/${role}`).catch(() => undefined)
    await server?.close()
  })

  it('marks a deleted document instead of removing it, with the change time', async () => {
    const id = await insert('deleted-one')
    const response = await call(writerToken, 'DELETE', `${base}/documents/${id}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ deletedCount: 1 })
    const document = await stored({ _id: new ObjectId(id) })
    expect(document!.deletedAt).toBeInstanceOf(Date)
    expect(document!.updatedAt).toEqual(document!.deletedAt)
  })

  it('hides deleted documents from every read and from writes; a second delete is 404', async () => {
    const id = await insert('hidden-one')
    await insert('kept-one')
    await call(writerToken, 'DELETE', `${base}/documents/${id}`)
    const names = (documents: Array<{ name: string }>) => documents.map(document => document.name)
    expect(names(await (await call(writerToken, 'GET', `${base}/documents`)).json())).not.toContain('hidden-one')
    expect(names(await (await call(writerToken, 'GET', `${base}/documents`)).json())).toContain('kept-one')
    expect((await (await call(writerToken, 'GET', `${base}/documents/count?filter=name:hidden-one`)).json()).count).toBe(0)
    expect((await call(writerToken, 'GET', `${base}/documents/${id}`)).status).toBe(404)
    expect((await call(writerToken, 'PATCH', `${base}/documents/${id}/partial`, { name: 'back' })).status).toBe(404)
    expect((await call(writerToken, 'DELETE', `${base}/documents/${id}`)).status).toBe(404)
    expect(await (await call(writerToken, 'POST', `${base}/distinct/name`)).json()).not.toContain('hidden-one')
  })

  it('shows deleted documents to administrators with withDeleted, refuses it without the administrate grant', async () => {
    const id = await insert('admin-sees')
    await call(adminToken, 'DELETE', `${base}/documents/${id}`)
    const document = await (await call(adminToken, 'GET', `${base}/documents/${id}?withDeleted=true`)).json()
    expect(document).toMatchObject({ name: 'admin-sees' })
    expect(document.deletedAt).toBeDefined()
    expect((await (await call(adminToken, 'GET', `${base}/documents/count?filter=name:admin-sees&withDeleted=true`)).json()).count).toBe(1)
    const refused = await call(writerToken, 'GET', `${base}/documents?withDeleted=true`)
    expect(refused.status).toBe(403)
    expect(refused.headers.get('x-error-message')).toBe('withDeleted needs the administrate grant of the collection')
    expect((await call(adminToken, 'GET', `${base}/documents?withDeleted=yes`)).status).toBe(400)
  })

  it('restores a deleted document; restoring one that is not deleted is 404', async () => {
    const id = await insert('restored-one')
    await call(writerToken, 'DELETE', `${base}/documents/${id}`)
    const restored = await call(writerToken, 'POST', `${base}/documents/${id}/restore`)
    expect(restored.status).toBe(200)
    expect(await stored({ _id: new ObjectId(id) })).not.toHaveProperty('deletedAt')
    expect((await call(writerToken, 'GET', `${base}/documents/${id}`)).status).toBe(200)
    expect((await call(writerToken, 'POST', `${base}/documents/${id}/restore`)).status).toBe(404)
    const undeclared = await call(adminToken, 'POST', `/mongodb/collections/${collection}_plain/documents/${id}/restore`)
    expect(undeclared.status).toBe(404)
    expect(undeclared.headers.get('x-error-message')).toContain('declare it with softDelete: true')
  })

  it('marks every document of a many delete', async () => {
    await insert('many-a')
    await insert('many-b')
    const response = await call(writerToken, 'DELETE', `${base}/documents/many/delete`, { name: { $in: ['many-a', 'many-b'] } })
    expect(await response.json()).toMatchObject({ deletedCount: 2 })
    expect(await withDatabase(db => db.collection(collection).countDocuments({ name: { $in: ['many-a', 'many-b'] }, deletedAt: { $exists: true } }))).toBe(2)
  })

  it('creates the purge index (TTL on deletedAt for marked documents), changes and drops it with the option', async () => {
    const index = (await withDatabase(db => db.collection(collection).indexes())).find(entry => entry.name === 'mongocamp_purge_deletedAt')
    expect(index).toMatchObject({ key: { deletedAt: 1 }, expireAfterSeconds: 30 * 86_400, partialFilterExpression: { deletedAt: { $exists: true } } })
    const client = new MongoClient(target().mongoUrl!)
    await client.connect()
    try {
      const db = client.db(target().database)
      const logger = { info: () => {}, warn: () => {}, error: () => {} }
      const declared = (purgeAfterDays?: number) => ({ definition: { name: collection, schema: z.object({}) }, databaseName: db.databaseName, validation: 'warn' as const, behaviours: { softDelete: { field: 'deletedAt', ...(purgeAfterDays ? { purgeAfterDays } : {}) }, protectedFields: [] }, indexes: [], refs: [] })
      expect(await syncPurgeIndex(db, declared(30), logger)).toBe('unchanged')
      expect(await syncPurgeIndex(db, declared(7), logger)).toBe('changed')
      expect((await db.collection(collection).indexes()).find(entry => entry.name === purgeIndexName({ field: 'deletedAt' }))?.expireAfterSeconds).toBe(7 * 86_400)
      expect(await syncPurgeIndex(db, declared(), logger)).toBe('dropped')
      expect((await db.collection(collection).indexes()).some(entry => entry.name === 'mongocamp_purge_deletedAt')).toBe(false)
    }
    finally {
      await client.close()
    }
  })
})
