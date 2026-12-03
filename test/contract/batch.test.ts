import { randomBytes } from 'node:crypto'
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.10.0 (plan 10 phase 10): POST /mongodb/batch — atomic in a transaction (replica set), or one after another with every result

const replicaSetUrl = process.env.MONGO_RS_URL

const post = (server: ExtraServer, token: string, body: unknown) => fetch(`${server.baseUrl}/mongodb/batch`, {
  method: 'POST',
  headers: { ...bearer(token), 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe.runIf(isInProcess())('batch (one after another)', () => {
  const suffix = randomBytes(3).toString('hex')
  const notes = `batch_notes_${suffix}`
  const locked = `batch_locked_${suffix}`
  const role = `batch_role_${suffix}`
  const writer = { user: `batch_writer_${suffix}`, password: 'batch-writer-password' }
  let server: ExtraServer
  let admin: string
  let token: string

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([defineMongocampCollection({ name: notes, schema: z.looseObject({ text: z.string().min(1) }), validation: 'error' })]))
    admin = await loginToken(adminCredentials, server.baseUrl)
    const call = (method: string, path: string, body: unknown) => fetch(`${server.baseUrl}${path}`, { method, headers: { ...bearer(admin), 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await call('PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: [{ name: notes, read: true, write: true, administrate: false, grantType: 'COLLECTION' }, { name: locked, read: true, write: false, administrate: false, grantType: 'COLLECTION' }] })).status).toBe(200)
    expect((await call('PUT', '/admin/users', { userId: writer.user, password: writer.password, roles: [role] })).status).toBe(200)
    token = await loginToken(writer, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      await db.collection(notes).drop().catch(() => false)
      await db.collection(locked).drop().catch(() => false)
    })
    await fetch(`${server.baseUrl}/admin/users/${writer.user}`, { method: 'DELETE', headers: bearer(admin) }).catch(() => undefined)
    await fetch(`${server.baseUrl}/admin/roles/${role}`, { method: 'DELETE', headers: bearer(admin) }).catch(() => undefined)
    await server?.close()
  })

  it('runs every operation and reports each result, failures included', async () => {
    const id = new ObjectId()
    await withDatabase(db => db.collection(notes).insertOne({ _id: id, text: 'first' }))
    const response = await post(server, token, {
      atomic: false,
      operations: [
        { op: 'insert', collection: notes, document: { text: 'second', at: { $date: '2026-12-03T10:00:00Z' } } },
        { op: 'insert', collection: notes, document: { text: '' } },
        { op: 'update', collection: notes, id: id.toHexString(), document: { text: 'first changed' } },
        { op: 'insert', collection: locked, document: { text: 'no grant' } },
        { op: 'delete', collection: notes, id: new ObjectId().toHexString() },
      ],
    })
    expect(response.status).toBe(200)
    const { atomic, results } = await response.json()
    expect(atomic).toBe(false)
    expect(results.map((result: { ok: boolean }) => result.ok)).toEqual([true, false, true, false, false])
    expect(results[0].insertedId).toMatch(/^[0-9a-f]{24}$/)
    expect(results[1].error).toMatchObject({ code: 4010, issues: [expect.objectContaining({ path: 'text' })] })
    expect(results[2]).toMatchObject({ matchedCount: 1, modifiedCount: 1 })
    expect(results[4].error.msg).toContain('could not find document')
    expect(await withDatabase(db => db.collection(notes).findOne({ text: 'second' }))).toMatchObject({ at: expect.any(Date) })
    expect(await withDatabase(db => db.collection(locked).countDocuments())).toBe(0)
  })

  it('checks the body and the size of a batch', async () => {
    expect((await post(server, token, { operations: [] })).status).toBe(400)
    expect((await post(server, token, { operations: [{ op: 'upsert', collection: notes }] })).status).toBe(400)
    expect((await post(server, token, { operations: [{ op: 'update', collection: notes, document: {} }] })).status).toBe(400)
    const tooMany = await post(server, token, { atomic: false, operations: Array.from({ length: 1001 }, () => ({ op: 'insert', collection: notes, document: { text: 'x' } })) })
    expect(tooMany.status).toBe(413)
    expect(tooMany.headers.get('x-error-code')).toBe('4134')
  })

  it('answers 501 for an atomic batch without transactions', async () => {
    if (await server.core.context.database.supportsTransactions()) {
      return
    }
    const response = await post(server, token, { operations: [{ op: 'insert', collection: notes, document: { text: 'atomic' } }] })
    expect(response.status).toBe(501)
    expect(response.headers.get('x-error-code')).toBe('5012')
  })
})

describe.runIf(isInProcess() && replicaSetUrl !== undefined)('batch (atomic, replica set)', () => {
  const suffix = randomBytes(3).toString('hex')
  const orders = `batch_orders_${suffix}`
  const stock = `batch_stock_${suffix}`
  let server: ExtraServer
  let client: MongoClient
  let token: string
  const db = () => client.db(server.core.context.database.db().databaseName)

  beforeAll(async () => {
    const staticAuth = {
      AUTH_HANDLER: 'static',
      AUTH_USERS: JSON.stringify([{ userId: 'batch_admin', password: 'batch-admin-password', roles: ['batchAdmin'] }]),
      AUTH_ROLES: JSON.stringify([{ name: 'batchAdmin', isAdmin: true, collectionGrants: [] }]),
    }
    server = await startExtraServer({ ...staticAuth, CONNECTION_DATABASE: `mongocamp_batch_${suffix}` }, { featureSwitches: false, connectionUri: replicaSetUrl })
    await server.core.use(collections([defineMongocampCollection({ name: orders, schema: z.looseObject({ qty: z.number().int().min(1) }), validation: 'error' })]))
    client = new MongoClient(replicaSetUrl!)
    await client.connect()
    await db().createCollection(orders).catch(() => undefined)
    await db().createCollection(stock).catch(() => undefined)
    token = await loginToken({ user: 'batch_admin', password: 'batch-admin-password' }, server.baseUrl)
  })

  afterAll(async () => {
    await client?.db(server.core.context.database.db().databaseName).dropDatabase().catch(() => undefined)
    await client?.close()
    await server?.close()
  })

  it('commits all operations together', async () => {
    const stockId = new ObjectId()
    await db().collection(stock).insertOne({ _id: stockId, count: 5 })
    const response = await post(server, token, { operations: [
      { op: 'insert', collection: orders, document: { qty: 2 } },
      { op: 'update', collection: stock, id: stockId.toHexString(), document: { count: 3 } },
    ] })
    expect(response.status).toBe(200)
    expect((await response.json()).results).toEqual([{ ok: true, insertedId: expect.any(String) }, { ok: true, matchedCount: 1, modifiedCount: 1 }])
    expect(await db().collection(stock).findOne({ _id: stockId })).toMatchObject({ count: 3 })
  })

  it('rolls everything back when one operation fails, naming it', async () => {
    const before = await db().collection(orders).countDocuments()
    const response = await post(server, token, { operations: [
      { op: 'insert', collection: orders, document: { qty: 1 } },
      { op: 'insert', collection: stock, document: { count: 9 } },
      { op: 'insert', collection: orders, document: { qty: 0 } },
    ] })
    expect(response.status).toBe(400)
    expect((await response.json()).msg).toMatch(/^operation 2 \(insert batch_orders_/)
    expect(await db().collection(orders).countDocuments()).toBe(before)
    expect(await db().collection(stock).countDocuments({ count: 9 })).toBe(0)
  })
})
