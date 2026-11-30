/* eslint-disable @typescript-eslint/no-explicit-any -- the JSON answers of the API are checked field by field */
import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.4.0 (plan 05 phase 7): expand=ref on the read routes, with the grant and the read scope of the target collection

describe.runIf(isInProcess())('expand', () => {
  const suffix = randomBytes(3).toString('hex')
  const orders = `expand_orders_${suffix}`
  const customers = `expand_customers_${suffix}`
  const tags = `expand_tags_${suffix}`
  const vault = `expand_vault_${suffix}`
  const role = `expand_role_${suffix}`
  const alice = { user: `expand_alice_${suffix}`, password: 'expand-alice-password' }
  const bob = { user: `expand_bob_${suffix}`, password: 'expand-bob-password' }
  let server: ExtraServer
  let aliceToken: string
  let adminToken: string
  const ids: Record<string, ObjectId> = {}

  const get = async (token: string, path: string) => {
    const response = await fetch(`${server.baseUrl}/mongodb/collections/${path}`, { headers: bearer(token) })
    return { status: response.status, body: await response.json() as any }
  }
  const post = async (token: string, path: string, body: unknown) => {
    const response = await fetch(`${server.baseUrl}/mongodb/collections/${path}`, { method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, text: await response.text() }
  }
  const byNumber = (items: any[]) => Object.fromEntries(items.map(item => [item.number, item]))

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    const id = z.instanceof(ObjectId)
    await server.core.use(collections([
      defineMongocampCollection({ name: customers, schema: z.object({ _id: id.optional(), name: z.string(), email: z.string().optional() }), owner: true, softDelete: true, indexes: [{ fields: { email: 1 }, unique: true, sparse: true }] }),
      defineMongocampCollection({ name: tags, schema: z.object({ _id: id.optional(), label: z.string() }) }),
      defineMongocampCollection({
        name: orders,
        schema: z.object({ _id: id.optional(), number: z.int(), customerId: id.nullable().optional(), tagIds: z.array(id).optional(), vaultId: id.optional(), userId: id.optional() }),
        refs: { customerId: customers, tagIds: tags, vaultId: vault, userId: 'mc_users' },
      }),
    ]))
    adminToken = await loginToken(adminCredentials, server.baseUrl)
    const call = (method: string, path: string, body: unknown) => fetch(`${server.baseUrl}${path}`, { method, headers: { ...bearer(adminToken), 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const grant = (name: string) => ({ name, read: true, write: true, administrate: false, grantType: 'COLLECTION' })
    expect((await call('PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: [grant(orders), grant(customers), grant(tags)] })).status).toBe(200)
    for (const user of [alice, bob]) {
      expect((await call('PUT', '/admin/users', { userId: user.user, password: user.password, roles: [role] })).status).toBe(200)
    }
    aliceToken = await loginToken(alice, server.baseUrl)

    const insert = async (collection: string, user: string, document: Record<string, unknown>) => (await server.core.collection(collection, { user }).insert(document)).insertedIds![0]!
    ids.ada = new ObjectId(await insert(customers, alice.user, { name: 'Ada' }))
    ids.gone = new ObjectId(await insert(customers, alice.user, { name: 'Gone' }))
    ids.bobs = new ObjectId(await insert(customers, bob.user, { name: 'Bobs customer' }))
    ids.red = new ObjectId(await insert(tags, 'system', { label: 'red' }))
    ids.blue = new ObjectId(await insert(tags, 'system', { label: 'blue' }))
    ids.secret = new ObjectId(await insert(vault, 'system', { code: 'top secret' }))
    await server.core.collection(customers, { user: alice.user }).remove(ids.gone)
    const admin = await withDatabase(db => db.collection('mc_users').findOne({ userId: 'admin' }))
    ids.admin = admin!._id as ObjectId
    await server.core.collection(orders, { user: 'system' }).insertMany([
      { number: 1, customerId: ids.ada, tagIds: [ids.blue, new ObjectId(), ids.red], vaultId: ids.secret, userId: ids.admin },
      { number: 2, customerId: ids.gone },
      { number: 3, customerId: ids.bobs },
      { number: 4, customerId: null },
      { number: 5 },
    ])
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [orders, customers, tags, vault]) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    await server?.close()
  })

  it('replaces a reference by the document, an array keeps its order without the missing ones', async () => {
    const { status, body } = await get(aliceToken, `${orders}/documents?expand=customerId&expand=tagIds&sort=number`)
    expect(status).toBe(200)
    const order = byNumber(body)[1]
    expect(order.customerId).toMatchObject({ name: 'Ada', owner: alice.user })
    expect(order.tagIds.map((tag: any) => tag.label)).toEqual(['blue', 'red'])
    // not expanded: unchanged id
    expect(order.vaultId).toEqual({ $oid: ids.secret!.toHexString() })
  })

  it('applies the read scope of the target: soft deleted and foreign documents are null, a missing field stays missing', async () => {
    const items = byNumber((await get(aliceToken, `${orders}/documents?expand=customerId`)).body)
    expect(items[2].customerId).toBeNull()
    expect(items[3].customerId).toBeNull()
    expect(items[4].customerId).toBeNull()
    expect('customerId' in items[5]).toBe(false)
  })

  it('answers null for a target without read grant', async () => {
    const { status, body } = await get(aliceToken, `${orders}/documents/${(await withDatabase(db => db.collection(orders).findOne({ number: 1 })))!._id}?expand=vaultId`)
    expect(status).toBe(200)
    expect(body.vaultId).toBeNull()
  })

  it('never answers the secrets of the users collection', async () => {
    const { body } = await get(adminToken, `${orders}/documents?expand=userId&filter=number:1`)
    expect(body[0].userId).toMatchObject({ userId: 'admin' })
    expect(body[0].userId).not.toHaveProperty('password')
  })

  it('works for find, search and the export by body', async () => {
    const found = JSON.parse((await post(aliceToken, `${orders}/documents?rowsPerPage=10`, { filter: { number: 1 }, sort: {}, projection: {}, expand: ['customerId'] })).text)
    expect(found[0].customerId.name).toBe('Ada')
    const searched = JSON.parse((await post(aliceToken, `${orders}/documents/search`, { filter: 'number:1', expand: ['tagIds'] })).text)
    expect(searched[0].tagIds).toHaveLength(2)
    const exported = await post(aliceToken, `${orders}/documents/export?format=ndjson`, { sort: ['number'], expand: ['customerId'] })
    expect(exported.status).toBe(200)
    const lines = exported.text.trim().split('\n').map(line => JSON.parse(line))
    expect(lines.map(line => line.customerId?.name ?? null)).toEqual(['Ada', null, null, null, null])
  })

  it('filters a declared ref by the id of its target with Lucene (2.6.0)', async () => {
    const ada = ids.ada!.toHexString()
    const count = async (filter: string) => (await get(adminToken, `${orders}/documents/count?filter=${encodeURIComponent(filter)}`)).body.count
    expect(await count(`customerId:${ada}`)).toBe(1)
    expect(await count(`customerId:"${ada}"`)).toBe(1)
    expect(await count(`tagIds:${ids.red!.toHexString()}`)).toBe(1)
    expect(await count(`customerId:${ada} OR customerId:${ids.bobs!.toHexString()}`)).toBe(2)
    expect(await count(`number:[1 TO 3] AND -customerId:${ada}`)).toBe(2)
    // vaultId is a ref too, a field without a ref declaration keeps the plain text term
    expect(await count(`vaultId:${ids.secret!.toHexString()}`)).toBe(1)
    expect(await count(`number:1 AND otherId:${ada}`)).toBe(0)
    const searched = JSON.parse((await post(adminToken, `${orders}/documents/search`, { filter: `customerId:${ada}` })).text)
    expect(searched.map((order: any) => order.number)).toEqual([1])
    const exported = await fetch(`${server.baseUrl}/mongodb/collections/${orders}/documents/export?format=ndjson&filter=${encodeURIComponent(`customerId:${ada}`)}`, { headers: bearer(adminToken) })
    expect((await exported.text()).trim().split('\n').filter(line => !line.includes('$end'))).toHaveLength(1)
    const aggregated = JSON.parse((await post(adminToken, `${orders}/aggregate`, { pipeline: [{ stage: 'count', value: 'n' }], filter: `customerId:${ada}` })).text)
    expect(aggregated).toEqual([{ n: 1 }])
    const served = await server.core.collection(orders, { user: 'system' }).count(`customerId:${ada}`)
    expect(served).toBe(1)
  })

  it('tells the references in both directions in the declaration (2.6.0)', async () => {
    const target = (await get(aliceToken, `${customers}/declaration`)).body
    expect(target.referencedBy).toEqual([{ collection: orders, database: server.core.context.database.db().databaseName, field: 'customerId', many: false }])
    const source = (await get(aliceToken, `${orders}/declaration`)).body
    expect(source.refs).toContainEqual({ field: 'tagIds', collection: tags, many: true })
    expect(source.refs.every((ref: any) => typeof ref.many === 'boolean')).toBe(true)
    expect(source.referencedBy).toEqual([])
  })

  it('describes the indexes as index details do, with their origin (2.6.0)', async () => {
    const { indexes } = (await get(aliceToken, `${customers}/declaration`)).body
    expect(indexes).toEqual([
      { name: 'mongocamp_idx_email_1', key: { email: 1 }, unique: true, sparse: true, origin: 'declaration', partialFilterExpression: { deletedAt: null }, partialFilterFrom: 'softDelete' },
      { name: 'mongocamp_idx_owner_1', key: { owner: 1 }, unique: false, sparse: false, origin: 'owner' },
    ])
  })

  it('refuses unknown references, too many and a csv export', async () => {
    const unknown = await get(aliceToken, `${orders}/documents?expand=number`)
    expect(unknown.status).toBe(400)
    expect(unknown.body.msg).toContain('the references are customerId, tagIds, vaultId, userId')
    expect((await get(aliceToken, `${customers}/documents?expand=x`)).body.msg).toContain('declares no references')
    expect((await get(aliceToken, `${orders}/documents?expand=a,b,c,d,e,f`)).status).toBe(400)
    const csv = await fetch(`${server.baseUrl}/mongodb/collections/${orders}/documents/export?format=csv&expand=customerId`, { headers: bearer(aliceToken) })
    expect(csv.status).toBe(400)
  })

  it('expands in server code', async () => {
    const [order] = await server.core.collection<any>(orders, { user: alice.user }).find({ filter: { number: 1 }, expand: ['customerId', 'tagIds'] })
    expect(order.customerId.name).toBe('Ada')
    expect(order.customerId._id).toBeInstanceOf(ObjectId)
    expect(order.tagIds.map((tag: any) => tag.label)).toEqual(['blue', 'red'])
  })
})
