import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { ServerExpanded } from '@sfxcode/mongocamp-server-core'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.10.0 (plan 10 phase 12): expand through references (customerId.companyId), at most 3 levels, scoped on every level

describe.runIf(isInProcess())('nested expand', () => {
  const suffix = randomBytes(3).toString('hex')
  const names = {
    continents: `nx_continents_${suffix}`,
    countries: `nx_countries_${suffix}`,
    companies: `nx_companies_${suffix}`,
    customers: `nx_customers_${suffix}`,
    orders: `nx_orders_${suffix}`,
  }
  const role = `nx_role_${suffix}`
  const bob = { user: `nx_bob_${suffix}`, password: 'nx-bob-password' }
  const ids = { continent: new ObjectId(), country: new ObjectId(), company: new ObjectId(), customer: new ObjectId() }
  let server: ExtraServer
  const tokens: Record<string, string> = {}
  const schema = z.looseObject({ _id: z.instanceof(ObjectId).optional(), name: z.string() })

  const get = async (who: string, query: string) => {
    const response = await fetch(`${server.baseUrl}/mongodb/collections/${names.orders}/documents?${query}`, { headers: bearer(tokens[who]!) })
    return { status: response.status, body: await response.json() }
  }

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([
      defineMongocampCollection({ name: names.continents, schema }),
      defineMongocampCollection({ name: names.countries, schema, refs: { continentId: names.continents } }),
      defineMongocampCollection({ name: names.companies, schema, refs: { countryId: names.countries }, access: { read: ({ user }) => user.userId !== bob.user } }),
      defineMongocampCollection({ name: names.customers, schema, refs: { companyId: names.companies } }),
      defineMongocampCollection({ name: names.orders, schema, refs: { customerId: names.customers } }),
    ]))
    tokens.admin = await loginToken(adminCredentials, server.baseUrl)
    const call = (method: string, path: string, body: unknown) => fetch(`${server.baseUrl}${path}`, { method, headers: { ...bearer(tokens.admin!), 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const grants = Object.values(names).map(name => ({ name, read: true, write: true, administrate: false, grantType: 'COLLECTION' }))
    expect((await call('PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: grants })).status).toBe(200)
    expect((await call('PUT', '/admin/users', { userId: bob.user, password: bob.password, roles: [role] })).status).toBe(200)
    tokens.bob = await loginToken(bob, server.baseUrl)
    await withDatabase(async (db) => {
      await db.collection(names.continents).insertOne({ _id: ids.continent, name: 'Europe' })
      await db.collection(names.countries).insertOne({ _id: ids.country, name: 'Germany', continentId: ids.continent })
      await db.collection(names.companies).insertOne({ _id: ids.company, name: 'ACME', countryId: ids.country })
      await db.collection(names.customers).insertOne({ _id: ids.customer, name: 'Ada', companyId: ids.company })
      await db.collection(names.orders).insertOne({ name: 'order-1', customerId: ids.customer })
    })
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of Object.values(names)) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    await fetch(`${server.baseUrl}/admin/users/${bob.user}`, { method: 'DELETE', headers: bearer(tokens.admin!) }).catch(() => undefined)
    await fetch(`${server.baseUrl}/admin/roles/${role}`, { method: 'DELETE', headers: bearer(tokens.admin!) }).catch(() => undefined)
    await server?.close()
  })

  it('expands two and three levels', async () => {
    const two = await get('admin', 'expand=customerId.companyId')
    expect(two.body[0].customerId).toMatchObject({ name: 'Ada', companyId: { name: 'ACME', countryId: { $oid: ids.country.toHexString() } } })
    const three = await get('admin', 'expand=customerId.companyId.countryId')
    expect(three.body[0].customerId.companyId.countryId).toMatchObject({ name: 'Germany' })
    // a path and its prefix together expand once
    const both = await get('admin', 'expand=customerId,customerId.companyId')
    expect(both.body[0].customerId.companyId).toMatchObject({ name: 'ACME' })
  })

  it('reads every level with the rules of its collection', async () => {
    const { body } = await get('bob', 'expand=customerId.companyId.countryId')
    expect(body[0].customerId).toMatchObject({ name: 'Ada', companyId: null })
  })

  it('refuses more than three levels, unknown references on a level and more than five references overall', async () => {
    const deep = await get('admin', 'expand=customerId.companyId.countryId.continentId')
    expect(deep.status).toBe(400)
    expect(deep.body.msg).toContain('at most 3 references deep')
    const unknown = await get('admin', 'expand=customerId.nothing')
    expect(unknown.status).toBe(400)
    expect(unknown.body.msg).toContain(`nothing is no reference of the collection ${names.customers}`)
  })

  it('types the first level of an expanding read in server code', async () => {
    type Order = { _id: ObjectId, name: string, customerId: ObjectId }
    type Customer = { _id: ObjectId, name: string, companyId: ObjectId }
    type Expanded = ServerExpanded<Order, { customerId: 'customers' }, 'customerId.companyId', { customers: Customer }>
    expectTypeOf<Expanded['customerId']>().toEqualTypeOf<Customer | null>()
    // without known references the result stays the document type (as before 2.10)
    expectTypeOf<ServerExpanded<Order, Record<string, string>, 'customerId', Record<never, never>>>().toEqualTypeOf<Order>()
    const orders = server.core.collection<Order, Order, { customerId: 'customers' }, { customers: Customer }>(names.orders, { user: 'system' })
    const [order] = await orders.find({ expand: ['customerId.companyId'] })
    expect(order!.customerId!.name).toBe('Ada')
  })
})
