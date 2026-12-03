import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.10.0 (plan 10 phases 2-3): access rules on every read path and on the writes, on top of the grants

describe.runIf(isInProcess())('access rules', () => {
  const suffix = randomBytes(3).toString('hex')
  const articles = `access_articles_${suffix}`
  const salaries = `access_salaries_${suffix}`
  const reviews = `access_reviews_${suffix}`
  const editorRole = `access_editor_${suffix}`
  const readerRole = `access_reader_${suffix}`
  const alice = { user: `access_alice_${suffix}`, password: 'access-alice-password' }
  const bob = { user: `access_bob_${suffix}`, password: 'access-bob-password' }
  const salaryId = new ObjectId()
  let server: ExtraServer
  const tokens: Record<string, string> = {}

  const call = (who: string, method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(tokens[who]!), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`
  const titles = async (who: string, path: string, method = 'GET', body?: unknown): Promise<string[]> => {
    const response = await call(who, method, path, body)
    expect(response.status).toBe(200)
    return ((await response.json()) as Array<{ title: string }>).map(document => document.title).sort()
  }
  const insertAs = async (who: string, document: Record<string, unknown>): Promise<string> => {
    const response = await call(who, 'PUT', documents(articles), document)
    expect(response.status).toBe(200)
    return (await response.json()).insertedIds[0] as string
  }

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    const schema = z.looseObject({ _id: z.instanceof(ObjectId).optional(), title: z.string() })
    await server.core.use(collections([
      defineMongocampCollection({
        name: articles,
        schema,
        timestamps: { createdBy: 'author' },
        access: {
          read: ({ user }) => ({ $or: [{ published: true }, { author: user.userId }] }),
          create: [editorRole],
          update: ({ user }) => ({ author: user.userId }),
          delete: false,
        },
      }),
      defineMongocampCollection({ name: salaries, schema, access: { read: [editorRole] } }),
      defineMongocampCollection({ name: reviews, schema, refs: { salaryId: salaries } }),
    ]))
    tokens.admin = await loginToken(adminCredentials, server.baseUrl)
    const grants = [articles, salaries, reviews].map(name => ({ name, read: true, write: true, administrate: false, grantType: 'COLLECTION' }))
    expect((await call('admin', 'PUT', '/admin/roles', { name: editorRole, isAdmin: false, collectionGrants: grants })).status).toBe(200)
    expect((await call('admin', 'PUT', '/admin/roles', { name: readerRole, isAdmin: false, collectionGrants: grants })).status).toBe(200)
    for (const [key, credentials, role] of [['alice', alice, editorRole], ['bob', bob, readerRole]] as const) {
      expect((await call('admin', 'PUT', '/admin/users', { userId: credentials.user, password: credentials.password, roles: [role] })).status).toBe(200)
      tokens[key] = await loginToken(credentials, server.baseUrl)
    }
    await withDatabase(async (db) => {
      await db.collection(salaries).insertOne({ _id: salaryId, title: 'salary' })
      await db.collection(reviews).insertOne({ title: 'review', salaryId })
      await db.collection(articles).insertMany([
        { title: 'published', published: true, author: 'someone', kind: 'a' },
        { title: 'draft-of-someone', published: false, author: 'someone', kind: 'b' },
      ])
    })
    await insertAs('alice', { title: 'draft-of-alice', published: false, kind: 'b' })
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [articles, salaries, reviews]) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    for (const credentials of [alice, bob]) {
      await call('admin', 'DELETE', `/admin/users/${credentials.user}`).catch(() => undefined)
    }
    for (const role of [editorRole, readerRole]) {
      await call('admin', 'DELETE', `/admin/roles/${role}`).catch(() => undefined)
    }
    await server?.close()
  })

  it('narrows list, find, search, count, export, aggregate and distinct by the read filter', async () => {
    expect(await titles('bob', documents(articles))).toEqual(['published'])
    expect(await titles('alice', documents(articles))).toEqual(['draft-of-alice', 'published'])
    expect(await titles('bob', documents(articles), 'POST', { filter: {}, sort: {}, projection: {} })).toEqual(['published'])
    expect(await titles('bob', `${documents(articles)}/search`, 'POST', { filter: 'kind:b' })).toEqual([])
    expect((await (await call('bob', 'GET', `${documents(articles)}/count`)).json()).count).toBe(1)
    expect((await (await call('bob', 'GET', `${documents(articles)}/export?format=ndjson`)).text()).trim().split('\n')).toHaveLength(1)
    const grouped = await (await call('bob', 'POST', `/mongodb/collections/${articles}/aggregate`, { pipeline: [{ stage: 'group', value: { _id: '$kind' } }] })).json()
    expect(grouped).toEqual([{ _id: 'a' }])
    expect(await (await call('bob', 'POST', `/mongodb/collections/${articles}/distinct/kind`)).json()).toEqual(['a'])
    // administrators bypass the rules
    expect(await titles('admin', documents(articles))).toEqual(['draft-of-alice', 'draft-of-someone', 'published'])
  })

  it('answers 404 for a document outside the read filter', async () => {
    const draft = await withDatabase(db => db.collection(articles).findOne({ title: 'draft-of-someone' }))
    expect((await call('bob', 'GET', `${documents(articles)}/${draft!._id.toHexString()}`)).status).toBe(404)
  })

  it('refuses a role rule with 403 and expands a reference into it to null', async () => {
    expect((await call('bob', 'GET', documents(salaries))).status).toBe(403)
    expect(await titles('alice', documents(salaries))).toEqual(['salary'])
    const expanded = async (who: string) => ((await (await call(who, 'GET', `${documents(reviews)}?expand=salaryId`)).json()) as Array<{ salaryId: unknown }>)[0]!.salaryId
    expect(await expanded('bob')).toBeNull()
    expect(await expanded('alice')).toMatchObject({ title: 'salary' })
  })

  it('checks create by role', async () => {
    expect((await call('bob', 'PUT', documents(articles), { title: 'by-bob' })).status).toBe(403)
    expect((await call('bob', 'PUT', `${documents(articles)}/many/insert`, [{ title: 'by-bob-1' }])).status).toBe(403)
    expect(await withDatabase(db => db.collection(articles).countDocuments({ title: /^by-bob/ }))).toBe(0)
  })

  it('lets only the author update, nobody but administrators delete', async () => {
    const id = await insertAs('alice', { title: 'alice-article', published: true })
    expect((await call('bob', 'PATCH', `${documents(articles)}/${id}/partial`, { title: 'bob was here' })).status).toBe(404)
    expect((await call('bob', 'PATCH', `${documents(articles)}/${id}`, { title: 'bob replaced' })).status).toBe(404)
    expect((await (await call('bob', 'PATCH', `${documents(articles)}/many/update`, { filter: { title: 'alice-article' }, document: { title: 'many' } })).json()).modifiedCount).toBe(0)
    expect((await call('alice', 'PATCH', `${documents(articles)}/${id}/partial`, { title: 'alice-edited' })).status).toBe(200)
    expect((await call('alice', 'DELETE', `${documents(articles)}/${id}`)).status).toBe(403)
    expect((await call('alice', 'DELETE', `${documents(articles)}/many/delete`, { title: 'alice-edited' })).status).toBe(403)
    expect((await call('admin', 'DELETE', `${documents(articles)}/${id}`)).status).toBe(200)
  })

  it('shows the rules in the declaration answer', async () => {
    const declaration = await (await call('alice', 'GET', `/mongodb/collections/${articles}/declaration`)).json()
    expect(declaration.access).toEqual({
      read: { kind: 'custom' },
      create: { kind: 'roles', roles: [editorRole] },
      update: { kind: 'custom' },
      delete: { kind: 'none' },
      adminBypass: true,
    })
  })
})
