import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { MongocampError } from '@sfxcode/mongocamp-server-core'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

/** The error of a call that must fail. */
function failed(): never {
  throw new Error('the call succeeded')
}

// 2.4.0 (plan 05 phase 5): server code works with a collection like the API — grants, scope, validation, behaviours, events

describe.runIf(isInProcess())('server collection', () => {
  const suffix = randomBytes(3).toString('hex')
  const orders = `server_orders_${suffix}`
  const secret = `server_secret_${suffix}`
  const role = `server_role_${suffix}`
  const alice = { user: `server_alice_${suffix}`, password: 'server-alice-password' }
  const bob = { user: `server_bob_${suffix}`, password: 'server-bob-password' }
  let server: ExtraServer
  const created: string[] = []

  interface Order { _id?: ObjectId, customer: string, qty: number, owner?: string, _v?: number, createdAt?: Date }

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false, on: { 'document:create': event => void created.push(event.collectionName) } })
    await server.core.use(collections([defineMongocampCollection({
      name: orders,
      schema: z.object({ _id: z.instanceof(ObjectId).optional(), customer: z.string().min(1), qty: z.int().min(1).default(1) }),
      validation: 'error',
      timestamps: true,
      owner: true,
      versioned: true,
      audit: true,
    })]))
    const admin = await loginToken(adminCredentials, server.baseUrl)
    const call = (method: string, path: string, body: unknown) => fetch(`${server.baseUrl}${path}`, { method, headers: { ...bearer(admin), 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await call('PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: [{ name: orders, read: true, write: true, administrate: false, grantType: 'COLLECTION' }] })).status).toBe(200)
    for (const user of [alice, bob]) {
      expect((await call('PUT', '/admin/users', { userId: user.user, password: user.password, roles: [role] })).status).toBe(200)
    }
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(orders).drop().catch(() => false))
    await server?.close()
  })

  it('writes with the behaviours of the user and fires the events', async () => {
    const asAlice = server.core.collection<Order>(orders, { user: alice.user })
    const response = await asAlice.insert({ customer: 'Ada' } as Order)
    const order = await asAlice.findById(response.insertedIds![0]!)
    expect(order).toMatchObject({ customer: 'Ada', qty: 1, owner: alice.user, _v: 0 })
    expect(order!.createdAt).toBeInstanceOf(Date)
    expect(typeof order!.qty).toBe('number')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(created).toContain(orders)
    const history = await asAlice.history(order!)
    expect(history.map(record => record.operation)).toEqual(['insert'])
  })

  it('applies the read scope and the owner rules of the user', async () => {
    const id = (await server.core.collection<Order>(orders, { user: alice.user }).insert({ customer: 'Alice only' } as Order)).insertedIds![0]!
    const asBob = server.core.collection<Order>(orders, { user: bob.user })
    expect(await asBob.findById(id)).toBeNull()
    expect((await asBob.find({ filter: 'customer:"Alice only"' }))).toEqual([])
    const error = await asBob.update(id, { qty: 9 }).then(failed, caught => caught as MongocampError)
    expect(error).toMatchObject({ status: 404 })
  })

  it('checks the version of a document that was read, and validates', async () => {
    const asAlice = server.core.collection<Order>(orders, { user: alice.user })
    const id = (await asAlice.insert({ customer: 'Versioned' } as Order)).insertedIds![0]!
    const read = (await asAlice.findById(id))!
    await asAlice.update(read, { qty: 2 })
    const conflict = await asAlice.update(read, { qty: 3 }).then(failed, caught => caught as MongocampError)
    expect(conflict).toMatchObject({ status: 409, code: 4092 })
    expect(conflict.current).toMatchObject({ qty: 2 })
    // driver values, not Extended JSON
    expect(conflict.current!._id).toBeInstanceOf(ObjectId)
    expect(conflict.current!.createdAt).toBeInstanceOf(Date)
    const invalid = await asAlice.insert({ customer: '' } as Order).then(failed, caught => caught as MongocampError)
    expect(invalid).toMatchObject({ status: 400 })
    expect(invalid.issues?.[0]?.path).toBe('customer')
  })

  it('refuses a collection without grant and an unknown user', async () => {
    await expect(server.core.collection(secret, { user: alice.user }).find()).rejects.toMatchObject({ status: 403 })
    await expect(server.core.collection(orders, { user: 'nobody' }).find()).rejects.toMatchObject({ status: 401 })
  })

  it('works for the user of a request and as system', async () => {
    const token = await loginToken(bob, server.baseUrl)
    const request = new Request('http://localhost/', { headers: bearer(token) })
    const asRequest = server.core.collection<Order>(orders, { user: request })
    const id = (await asRequest.insert({ customer: 'Bob by request' } as Order)).insertedIds![0]!
    expect((await asRequest.findById(id))!.owner).toBe(bob.user)
    // system: every document, no owner rule
    const system = server.core.collection<Order>(orders, { user: 'system' })
    expect((await system.find({ sort: ['customer'] })).map(order => order.customer)).toEqual(expect.arrayContaining(['Ada', 'Alice only', 'Bob by request']))
    expect((await system.update(id, { qty: 5 })).modifiedCount).toBe(1)
    expect(await system.count({ owner: bob.user })).toBe(1)
  })
})
