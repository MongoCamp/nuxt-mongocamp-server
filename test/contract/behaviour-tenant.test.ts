import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { InferDocument } from '@sfxcode/mongocamp-server-core'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.10.0 (plan 10 phase 7): the tenant behaviour — inserts get the caller's tenant, every read and write sees one tenant only

describe.runIf(isInProcess())('behaviour tenant', () => {
  const suffix = randomBytes(3).toString('hex')
  const projects = `tenant_projects_${suffix}`
  const role = `tenant_role_${suffix}`
  const users = {
    alice: { user: `tenant_alice_${suffix}`, password: 'tenant-alice-password' },
    bob: { user: `tenant_bob_${suffix}`, password: 'tenant-bob-password' },
    carol: { user: `tenant_carol_${suffix}`, password: 'tenant-carol-password' },
  }
  const tenants: Record<string, string> = { [users.alice.user]: 'org-a', [users.bob.user]: 'org-b' }
  let server: ExtraServer
  const tokens: Record<string, string> = {}
  const declaration = defineMongocampCollection({
    name: projects,
    schema: z.looseObject({ _id: z.instanceof(ObjectId).optional(), name: z.string() }),
    tenant: { field: 'orgId', of: ({ user }) => tenants[user.userId] ?? null },
  })

  const call = (who: string, method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(tokens[who]!), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const documents = `/mongodb/collections/${projects}/documents`
  const names = async (who: string): Promise<string[]> => ((await (await call(who, 'GET', documents)).json()) as Array<{ name: string }>).map(document => document.name).sort()

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([declaration]))
    tokens.admin = await loginToken(adminCredentials, server.baseUrl)
    expect((await call('admin', 'PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: [{ name: projects, read: true, write: true, administrate: false, grantType: 'COLLECTION' }] })).status).toBe(200)
    for (const [key, credentials] of Object.entries(users)) {
      expect((await call('admin', 'PUT', '/admin/users', { userId: credentials.user, password: credentials.password, roles: [role] })).status).toBe(200)
      tokens[key] = await loginToken(credentials, server.baseUrl)
    }
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(projects).drop().catch(() => false))
    for (const credentials of Object.values(users)) {
      await call('admin', 'DELETE', `/admin/users/${credentials.user}`).catch(() => undefined)
    }
    await call('admin', 'DELETE', `/admin/roles/${role}`).catch(() => undefined)
    await server?.close()
  })

  it('types the tenant field as a system field', () => {
    expectTypeOf<InferDocument<typeof declaration>['orgId']>().toEqualTypeOf<string>()
  })

  it('stamps inserts with the caller\'s tenant, ignoring a sent one', async () => {
    const first = await call('alice', 'PUT', documents, { name: 'a-1', orgId: 'org-b' })
    expect(first.status, await first.clone().text()).toBe(200)
    expect((await call('bob', 'PUT', `${documents}/many/insert`, [{ name: 'b-1' }, { name: 'b-2' }])).status).toBe(200)
    expect(await withDatabase(db => db.collection(projects).find({}, { projection: { _id: 0, name: 1, orgId: 1 } }).sort({ name: 1 }).toArray()))
      .toEqual([{ name: 'a-1', orgId: 'org-a' }, { name: 'b-1', orgId: 'org-b' }, { name: 'b-2', orgId: 'org-b' }])
  })

  it('shows every tenant only its documents, administrators all', async () => {
    expect(await names('alice')).toEqual(['a-1'])
    expect(await names('bob')).toEqual(['b-1', 'b-2'])
    expect(await names('admin')).toEqual(['a-1', 'b-1', 'b-2'])
    expect((await (await call('alice', 'GET', `${documents}/count`)).json()).count).toBe(1)
    const grouped = await (await call('alice', 'POST', `/mongodb/collections/${projects}/aggregate`, { pipeline: [{ stage: 'group', value: { _id: '$orgId' } }] })).json()
    expect(grouped).toEqual([{ _id: 'org-a' }])
  })

  it('answers 404 for the documents of another tenant, on reads and writes', async () => {
    const other = await withDatabase(db => db.collection(projects).findOne({ name: 'b-1' }))
    const id = other!._id.toHexString()
    expect((await call('alice', 'GET', `${documents}/${id}`)).status).toBe(404)
    expect((await call('alice', 'PATCH', `${documents}/${id}/partial`, { name: 'hijacked' })).status).toBe(404)
    expect((await call('alice', 'DELETE', `${documents}/${id}`)).status).toBe(404)
    expect((await call('bob', 'PATCH', `${documents}/${id}`, { name: 'b-1 renamed', orgId: 'org-a' })).status).toBe(200)
    expect(await withDatabase(db => db.collection(projects).findOne({ _id: other!._id }))).toMatchObject({ name: 'b-1 renamed', orgId: 'org-b' })
  })

  it('refuses users without tenant with 403', async () => {
    expect((await call('carol', 'GET', documents)).status).toBe(403)
    expect((await call('carol', 'PUT', documents, { name: 'c-1' })).status).toBe(403)
  })

  it('creates the index of the tenant field and shows the behaviour in the declaration', async () => {
    const indexes = await withDatabase(db => db.collection(projects).indexes())
    expect(indexes.map(index => index.key)).toContainEqual({ orgId: 1 })
    const declared = await (await call('alice', 'GET', `/mongodb/collections/${projects}/declaration`)).json()
    expect(declared.tenant).toEqual({ field: 'orgId', adminBypass: true })
    expect(declared.systemFields).toContain('orgId')
  })
})
