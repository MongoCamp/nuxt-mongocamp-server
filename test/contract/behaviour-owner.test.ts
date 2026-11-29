import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.3.0 (plan 04 phase 7): owner access without own routes — only the creator writes, reads follow the rule, foreign documents are 404

describe.runIf(isInProcess())('behaviour owner', () => {
  const suffix = randomBytes(3).toString('hex')
  const privateNotes = `owner_private_${suffix}`
  const sharedNotes = `owner_shared_${suffix}`
  const publicNotes = `owner_public_${suffix}`
  const role = `owner_role_${suffix}`
  const alice = { user: `owner_alice_${suffix}`, password: 'owner-alice-password' }
  const bob = { user: `owner_bob_${suffix}`, password: 'owner-bob-password' }
  let server: ExtraServer
  const tokens: Record<string, string> = {}

  const call = (who: string, method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(tokens[who]!), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`
  const insert = async (who: string, collection: string, document: Record<string, unknown>): Promise<string> => {
    const response = await call(who, 'PUT', documents(collection), document)
    expect(response.status).toBe(200)
    return (await response.json()).insertedIds[0] as string
  }
  const names = async (who: string, collection: string): Promise<string[]> => ((await (await call(who, 'GET', documents(collection))).json()) as Array<{ text: string }>).map(document => document.text).sort()

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    const schema = z.looseObject({ _id: z.instanceof(ObjectId).optional(), text: z.string() })
    await server.core.use(collections([
      defineMongocampCollection({ name: privateNotes, schema, owner: true, timestamps: { createdBy: 'meta.createdBy' } }),
      defineMongocampCollection({ name: sharedNotes, schema, owner: { read: ({ user }) => ({ $or: [{ owner: user.userId }, { sharedWith: user.userId }] }) } }),
      defineMongocampCollection({ name: publicNotes, schema, owner: { read: 'all' } }),
    ]))
    tokens.admin = await loginToken(adminCredentials, server.baseUrl)
    const grants = [privateNotes, sharedNotes, publicNotes].map(name => ({ name, read: true, write: true, administrate: false, grantType: 'COLLECTION' }))
    expect((await call('admin', 'PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: grants })).status).toBe(200)
    for (const [key, credentials] of [['alice', alice], ['bob', bob]] as const) {
      expect((await call('admin', 'PUT', '/admin/users', { userId: credentials.user, password: credentials.password, roles: [role] })).status).toBe(200)
      tokens[key] = await loginToken(credentials, server.baseUrl)
    }
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [privateNotes, sharedNotes, publicNotes]) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    for (const credentials of [alice, bob]) {
      await call('admin', 'DELETE', `/admin/users/${credentials.user}`).catch(() => undefined)
    }
    await call('admin', 'DELETE', `/admin/roles/${role}`).catch(() => undefined)
    await server?.close()
  })

  it('makes the creator the owner (here the createdBy field of timestamps) and hides the document from others', async () => {
    const id = await insert('alice', privateNotes, { text: 'alice-private', meta: { createdBy: bob.user } })
    expect(await withDatabase(db => db.collection(privateNotes).findOne({ _id: new ObjectId(id) }))).toMatchObject({ meta: { createdBy: alice.user } })
    expect(await names('alice', privateNotes)).toEqual(['alice-private'])
    expect(await names('bob', privateNotes)).toEqual([])
    expect((await (await call('bob', 'GET', `${documents(privateNotes)}/count`)).json()).count).toBe(0)
    expect((await call('bob', 'GET', `${documents(privateNotes)}/${id}`)).status).toBe(404)
  })

  it('answers 404 to every write of someone else, and counts 0 for many writes', async () => {
    const id = await insert('alice', privateNotes, { text: 'alice-locked' })
    expect((await call('bob', 'PATCH', `${documents(privateNotes)}/${id}/partial`, { text: 'bob was here' })).status).toBe(404)
    expect((await call('bob', 'PATCH', `${documents(privateNotes)}/${id}`, { text: 'bob replaced' })).status).toBe(404)
    expect((await call('bob', 'DELETE', `${documents(privateNotes)}/${id}`)).status).toBe(404)
    expect((await (await call('bob', 'DELETE', `${documents(privateNotes)}/many/delete`, { text: 'alice-locked' })).json()).deletedCount).toBe(0)
    expect((await (await call('bob', 'PATCH', `${documents(privateNotes)}/many/update`, { filter: { text: 'alice-locked' }, document: { text: 'x' } })).json()).modifiedCount).toBe(0)
    expect((await call('alice', 'PATCH', `${documents(privateNotes)}/${id}/partial`, { text: 'alice-changed' })).status).toBe(200)
    expect(await withDatabase(db => db.collection(privateNotes).findOne({ _id: new ObjectId(id) }))).toMatchObject({ text: 'alice-changed' })
  })

  it('lets everybody read with read all, but only the owner write', async () => {
    const id = await insert('alice', publicNotes, { text: 'alice-public' })
    expect(await names('bob', publicNotes)).toEqual(['alice-public'])
    expect((await call('bob', 'GET', `${documents(publicNotes)}/${id}`)).status).toBe(200)
    expect((await call('bob', 'DELETE', `${documents(publicNotes)}/${id}`)).status).toBe(404)
    expect((await call('alice', 'DELETE', `${documents(publicNotes)}/${id}`)).status).toBe(200)
  })

  it('reads with the scope function of the application (own or shared)', async () => {
    await insert('alice', sharedNotes, { text: 'alice-shared', sharedWith: bob.user })
    await insert('alice', sharedNotes, { text: 'alice-alone' })
    expect(await names('bob', sharedNotes)).toEqual(['alice-shared'])
    expect(await names('alice', sharedNotes)).toEqual(['alice-alone', 'alice-shared'])
    const filtered = await call('bob', 'GET', `${documents(sharedNotes)}?filter=${encodeURIComponent('text:alice-alone')}`)
    expect(await filtered.json()).toEqual([])
  })

  it('lets administrators read and write every document', async () => {
    const id = await insert('alice', privateNotes, { text: 'alice-for-admin' })
    expect((await call('admin', 'GET', `${documents(privateNotes)}/${id}`)).status).toBe(200)
    expect((await call('admin', 'PATCH', `${documents(privateNotes)}/${id}/partial`, { text: 'admin-changed' })).status).toBe(200)
    expect(await withDatabase(db => db.collection(privateNotes).findOne({ _id: new ObjectId(id) }))).toMatchObject({ text: 'admin-changed', meta: { createdBy: alice.user } })
  })

  it('keeps the owner on a replace by the owner', async () => {
    const id = await insert('alice', publicNotes, { text: 'replace-me' })
    expect((await call('alice', 'PATCH', `${documents(publicNotes)}/${id}`, { text: 'replaced', owner: bob.user })).status).toBe(200)
    expect(await withDatabase(db => db.collection(publicNotes).findOne({ _id: new ObjectId(id) }))).toMatchObject({ text: 'replaced', owner: alice.user })
  })
})
