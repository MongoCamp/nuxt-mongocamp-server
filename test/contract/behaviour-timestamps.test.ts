import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.3.0 (plan 04 phase 3): timestamps and who-fields on every write path, under a nested object, through the API

describe.runIf(isInProcess())('behaviour timestamps', () => {
  const suffix = randomBytes(3).toString('hex')
  const notes = `stamped_notes_${suffix}`
  const flat = `stamped_flat_${suffix}`
  const plain = `stamped_plain_${suffix}`
  const userB = { user: `stamp_b_${suffix}`, password: 'stamp-b-password' }
  let server: ExtraServer
  let adminToken: string
  let tokenB: string

  const call = (token: string, method: string, path: string, body?: unknown, contentType = 'application/json') => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': contentType },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`
  const stored = (collection: string, filter: Record<string, unknown>) => withDatabase(db => db.collection(collection).findOne(filter))
  const recent = (value: unknown, since: number) => value instanceof Date && value.getTime() >= since - 1000 && value.getTime() <= Date.now() + 1000

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([
      defineMongocampCollection({
        name: notes,
        schema: z.object({ _id: z.instanceof(ObjectId).optional(), text: z.string(), metaData: z.object({ tags: z.array(z.string()).optional() }).optional() }),
        timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy', updatedBy: 'metaData.updatedBy' },
        validation: 'error',
      }),
      defineMongocampCollection({ name: flat, schema: z.looseObject({ text: z.string() }), timestamps: true }),
    ]))
    adminToken = await loginToken(adminCredentials, server.baseUrl)
    const created = await call(adminToken, 'PUT', '/admin/users', { userId: userB.user, password: userB.password, roles: ['adminRole'] })
    expect(created.status).toBe(200)
    tokenB = await loginToken(userB, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [notes, flat, plain]) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    await call(adminToken, 'DELETE', `/admin/users/${userB.user}`).catch(() => undefined)
    await server?.close()
  })

  it('writes creation and change values with the user on insert, keeps the creation values on later writes by another user', async () => {
    const since = Date.now()
    const inserted = await call(adminToken, 'PUT', documents(notes), { text: 'a', metaData: { tags: ['x'] } })
    const id = (await inserted.json()).insertedIds[0] as string
    const first = await stored(notes, { _id: new ObjectId(id) })
    expect(first!.metaData).toMatchObject({ tags: ['x'], createdBy: adminCredentials.user, updatedBy: adminCredentials.user })
    expect(recent(first!.metaData.created, since)).toBe(true)
    expect(first!.metaData.updated).toEqual(first!.metaData.created)

    await new Promise(resolve => setTimeout(resolve, 5))
    expect((await call(tokenB, 'PATCH', `${documents(notes)}/${id}/partial`, { text: 'b' })).status).toBe(200)
    const updated = await stored(notes, { _id: new ObjectId(id) })
    expect(updated!.metaData).toMatchObject({ tags: ['x'], created: first!.metaData.created, createdBy: adminCredentials.user, updatedBy: userB.user })
    expect(updated!.metaData.updated.getTime()).toBeGreaterThan(first!.metaData.created.getTime())

    expect((await call(adminToken, 'PATCH', `${documents(notes)}/${id}`, { text: 'c', metaData: { tags: [] } })).status).toBe(200)
    const replaced = await stored(notes, { _id: new ObjectId(id) })
    expect(replaced).toMatchObject({ text: 'c', metaData: { tags: [], created: first!.metaData.created, createdBy: adminCredentials.user, updatedBy: adminCredentials.user } })
  })

  it('stamps insertMany, imports and updateMany', async () => {
    expect((await call(adminToken, 'PUT', `${documents(flat)}/many/insert`, [{ text: 'm1' }, { text: 'm2' }])).status).toBe(200)
    const [m1, m2] = await withDatabase(db => db.collection(flat).find({ text: { $in: ['m1', 'm2'] } }).sort({ text: 1 }).toArray())
    expect(m1!.createdAt).toBeInstanceOf(Date)
    expect(m1!.createdAt).toEqual(m2!.createdAt)

    const lines = [{ text: 'i1' }, { text: 'i2' }].map(line => JSON.stringify(line)).join('\n')
    expect((await call(adminToken, 'POST', `${documents(flat)}/import`, lines, 'text/plain')).status).toBe(200)
    expect((await stored(flat, { text: 'i2' }))!.updatedAt).toBeInstanceOf(Date)

    await new Promise(resolve => setTimeout(resolve, 5))
    expect((await call(adminToken, 'PATCH', `${documents(flat)}/many/update`, { filter: { text: { $in: ['m1', 'm2'] } }, document: { done: true } })).status).toBe(200)
    const after = await stored(flat, { text: 'm1' })
    expect(after).toMatchObject({ done: true, createdAt: m1!.createdAt })
    expect(after!.updatedAt.getTime()).toBeGreaterThan(m1!.createdAt.getTime())
  })

  it('ignores timestamps a client sends', async () => {
    const forged = { $date: '2000-01-01T00:00:00Z' }
    await call(adminToken, 'PUT', documents(flat), { text: 'forged', createdAt: forged, updatedAt: forged })
    expect((await stored(flat, { text: 'forged' }))!.createdAt.getFullYear()).toBeGreaterThan(2020)
  })

  it('leaves collections without the behaviour alone', async () => {
    await call(adminToken, 'PUT', documents(plain), { text: 'p' })
    expect(await stored(plain, { text: 'p' })).not.toHaveProperty('createdAt')
  })
})
