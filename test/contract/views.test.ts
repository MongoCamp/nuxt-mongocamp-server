import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { InferViews } from '@sfxcode/mongocamp-server-core'
import { collections, defineMongocampCollection, defineMongocampView } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.10.0 (plan 10 phase 11): declared views — typed parameters, the caller's scope first, hidden fields gone, $lookup with grants

describe.runIf(isInProcess())('declared views', () => {
  const suffix = randomBytes(3).toString('hex')
  const orders = `views_orders_${suffix}`
  const secret = `views_secret_${suffix}`
  const role = `views_role_${suffix}`
  const alice = { user: `views_alice_${suffix}`, password: 'views-alice-password' }
  let server: ExtraServer
  const tokens: Record<string, string> = {}
  const declaration = defineMongocampCollection({
    name: orders,
    schema: z.looseObject({ _id: z.instanceof(ObjectId).optional(), customer: z.string(), qty: z.number() }),
    owner: { read: 'all' },
    fields: { margin: { read: ['nobody'] } },
    views: {
      byCustomer: defineMongocampView({
        params: z.object({ customer: z.string().min(1), since: z.date().optional() }),
        result: z.object({ _id: z.string(), total: z.number() }),
        pipeline: ({ customer, since }) => [
          { $match: { customer, ...(since !== undefined ? { at: { $gte: since } } : {}) } },
          { $group: { _id: '$customer', total: { $sum: '$qty' }, margin: { $sum: '$margin' } } },
        ],
      }),
      mine: defineMongocampView({ pipeline: (_params, { user }) => [{ $match: { owner: user.userId } }, { $project: { _id: 0, customer: 1 } }] }),
      withSecret: defineMongocampView({ pipeline: () => [{ $lookup: { from: secret, localField: 'customer', foreignField: 'name', as: 'secret' } }] }),
    },
  })

  const call = (who: string, method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(tokens[who]!), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const view = (who: string, name: string, body?: unknown, query = '') => call(who, 'POST', `/mongodb/collections/${orders}/views/${name}${query}`, body)

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([declaration]))
    tokens.admin = await loginToken(adminCredentials, server.baseUrl)
    expect((await call('admin', 'PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: [{ name: orders, read: true, write: true, administrate: false, grantType: 'COLLECTION' }] })).status).toBe(200)
    expect((await call('admin', 'PUT', '/admin/users', { userId: alice.user, password: alice.password, roles: [role] })).status).toBe(200)
    tokens.alice = await loginToken(alice, server.baseUrl)
    await withDatabase(db => db.collection(orders).insertMany([
      { customer: 'ada', qty: 2, margin: 10, owner: alice.user, at: new Date('2026-01-01T00:00:00Z') },
      { customer: 'ada', qty: 3, margin: 20, owner: 'someone', at: new Date('2026-06-01T00:00:00Z') },
      { customer: 'bob', qty: 1, margin: 5, owner: 'someone', at: new Date('2026-06-01T00:00:00Z') },
    ]))
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(orders).drop().catch(() => false))
    await call('admin', 'DELETE', `/admin/users/${alice.user}`).catch(() => undefined)
    await call('admin', 'DELETE', `/admin/roles/${role}`).catch(() => undefined)
    await server?.close()
  })

  it('types parameters and results', () => {
    type Views = InferViews<typeof declaration>
    expectTypeOf<Views['byCustomer']['params']>().toEqualTypeOf<{ customer: string, since?: Date | undefined }>()
    expectTypeOf<Views['byCustomer']['result']>().toEqualTypeOf<{ _id: string, total: number }>()
    expectTypeOf<Views['mine']['params']>().toEqualTypeOf<undefined>()
  })

  it('runs a view with validated parameters (Extended JSON), without hidden fields', async () => {
    const response = await view('alice', 'byCustomer', { params: { customer: 'ada' } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([{ _id: 'ada', total: 5, margin: 0 }])
    const since = await view('alice', 'byCustomer', { params: { customer: 'ada', since: { $date: '2026-03-01T00:00:00Z' } } })
    expect((await since.json())[0].total).toBe(3)
    expect(response.headers.get('x-pagination-count-rows')).toBe('1')
  })

  it('refuses invalid parameters with their issues, answers 404 for an unknown view', async () => {
    const invalid = await view('alice', 'byCustomer', { params: { customer: '' } })
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).issues).toEqual([expect.objectContaining({ path: 'customer' })])
    expect((await view('alice', 'nothing', {})).status).toBe(404)
  })

  it('gives the pipeline the user and keeps the read scope', async () => {
    expect(await (await view('alice', 'mine')).json()).toEqual([{ customer: 'ada' }])
  })

  it('needs the read grant for collections of $lookup', async () => {
    expect((await view('alice', 'withSecret')).status).toBe(403)
    expect((await view('admin', 'withSecret')).status).toBe(200)
  })

  it('lists the views in the declaration answer', async () => {
    const declared = await (await call('alice', 'GET', `/mongodb/collections/${orders}/declaration`)).json()
    expect(declared.views).toEqual([{ name: 'byCustomer', hasParams: true }, { name: 'mine', hasParams: false }, { name: 'withSecret', hasParams: false }])
  })
})
