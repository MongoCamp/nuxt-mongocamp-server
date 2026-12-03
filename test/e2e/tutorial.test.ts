import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'

// The app of the tutorial (docs/tutorial/app), step by step: every code block of the tutorial pages is a part of a file of this app, and
// what the pages say it does is checked here. Needs the local MongoDB; the database is created and dropped by this file.

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const database = `mongocamp_tutorial_${randomBytes(4).toString('hex')}`
// the env variables of the server win over the module options (`CONNECTION_DATABASE: 'shop'` of nuxt.config.ts)
process.env.CONNECTION_DATABASE = database
process.env.CONNECTION_HOST = new URL(mongoUrl).hostname
process.env.CONNECTION_PORT = new URL(mongoUrl).port || '27017'

await setup({ rootDir: fileURLToPath(new URL('../../docs/tutorial/app', import.meta.url)) })

const api = '/api/mongocamp-server'
interface Session { token: string, profile: { user: string } }
type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

async function login(userId: string, password: string): Promise<Session> {
  const result = await $fetch<{ authToken: string, userProfile: { user: string } }>(`${api}/auth/login`, { method: 'POST', body: { userId, password } })
  return { token: result.authToken, profile: result.userProfile }
}

/** A call of the API as a user: status and body. */
async function call(session: Session, method: string, path: string, body?: unknown): Promise<{ status: number, body: Json }> {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { authorization: `Bearer ${session.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await response.text()
  return { status: response.status, body: text === '' ? {} : JSON.parse(text) }
}

const page = async (session?: Session) => (await fetch('/', session ? { headers: { cookie: `mongocamp-session=${encodeURIComponent(JSON.stringify(session))}` } } : {})).text()

let ann: Session
let bob: Session
beforeAll(async () => {
  ann = await login('ann', 'ann-secret')
  bob = await login('bob', 'bob-secret')
})

afterAll(async () => {
  const client = new MongoClient(mongoUrl)
  await client.db(database).dropDatabase().catch(() => undefined)
  await client.close()
})

describe('step 1: setup', () => {
  it('serves the API of the embedded server and logs the users of the configuration in', async () => {
    expect(ann.profile.user).toBe('ann')
    expect((await fetch(`${api}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'ann', password: 'wrong' }) })).status).toBe(401)
    expect(await page()).toContain('<form')
  })
})

describe('steps 2 and 3: a collection with a schema, validation', () => {
  it('stores a valid customer and renders it on the server', async () => {
    expect((await call(ann, 'PUT', '/mongodb/collections/customers/documents', { name: 'Ada', email: 'ada@example.com' })).status).toBe(200)
    expect(await page(ann)).toContain('Ada &lt;ada@example.com&gt;')
  })

  it('refuses an invalid customer with the fields in issues', async () => {
    const invalid = await call(ann, 'PUT', '/mongodb/collections/customers/documents', { name: '', email: 'not an email' })
    expect(invalid.status).toBe(400)
    // the answer shown on the page of step 3
    expect(invalid.body).toEqual({
      code: 4010,
      msg: 'the document does not match the schema of the collection customers',
      additionalInfo: '',
      issues: [
        { path: 'name', message: 'Too small: expected string to have >=1 characters' },
        { path: 'email', message: 'Invalid email address' },
      ],
    })
  })
})

describe('steps 4 to 6: behaviours, hooks, indexes', () => {
  let customerId: string
  let orderId: string

  it('computes the total in the hook and ignores a total sent by the client', async () => {
    const customers = await call(ann, 'GET', '/mongodb/collections/customers/documents?filter=email:%22ada@example.com%22')
    customerId = customers.body[0]._id.$oid
    const created = await call(ann, 'PUT', '/mongodb/collections/orders/documents', { customerId: { $oid: customerId }, total: 1, items: [{ product: 'tea', qty: 2, price: 3.5 }, { product: 'cup', qty: 1, price: 4 }] })
    expect(created.status).toBe(200)
    orderId = created.body.insertedIds[0]
    const order = (await call(ann, 'GET', `/mongodb/collections/orders/documents/${orderId}`)).body
    expect(order).toMatchObject({ total: 11, status: 'open', createdBy: 'ann', _v: 0 })
    expect(order.createdAt).toBeDefined()
  })

  it('refuses a new order that is shipped (the hook throws)', async () => {
    const refused = await call(ann, 'PUT', '/mongodb/collections/orders/documents', { customerId: { $oid: customerId }, status: 'shipped', items: [{ product: 'tea', qty: 1, price: 1 }] })
    expect(refused.status).toBe(400)
    expect(refused.body.msg).toContain('cannot be shipped')
  })

  it('keeps the orders of a user from the others (owner)', async () => {
    expect((await call(bob, 'GET', `/mongodb/collections/orders/documents/${orderId}`)).status).toBe(404)
    expect((await call(bob, 'GET', '/mongodb/collections/orders/documents')).body).toEqual([])
  })

  it('answers 409 for a write based on an outdated version (versioned), recomputes the total on an update of the items', async () => {
    expect((await call(ann, 'PATCH', `/mongodb/collections/orders/documents/${orderId}/partial`, { status: 'paid', _v: 0 })).status).toBe(200)
    const stale = await call(ann, 'PATCH', `/mongodb/collections/orders/documents/${orderId}/partial`, { status: 'shipped', _v: 0 })
    expect(stale.status).toBe(409)
    expect(stale.body.current).toMatchObject({ status: 'paid', _v: 1 })
    expect((await call(ann, 'PATCH', `/mongodb/collections/orders/documents/${orderId}/partial`, { items: [{ product: 'tea', qty: 4, price: 2 }] })).status).toBe(200)
    expect((await call(ann, 'GET', `/mongodb/collections/orders/documents/${orderId}`)).body).toMatchObject({ total: 8, _v: 2 })
  })

  it('deletes softly, restores, and keeps the history (audit)', async () => {
    expect((await call(ann, 'DELETE', `/mongodb/collections/orders/documents/${orderId}`)).status).toBe(200)
    expect((await call(ann, 'GET', `/mongodb/collections/orders/documents/${orderId}`)).status).toBe(404)
    expect((await call(ann, 'POST', `/mongodb/collections/orders/documents/${orderId}/restore`)).status).toBe(200)
    // the records are written after the answer
    await new Promise(resolve => setTimeout(resolve, 200))
    const history = await call(ann, 'GET', `/mongodb/collections/orders/documents/${orderId}/history`)
    expect(history.body.map((record: Json) => record.operation)).toEqual(['restore', 'softDelete', 'update', 'update', 'insert'])
  })

  it('creates the declared indexes: a second customer with the same email is refused', async () => {
    const duplicate = await call(bob, 'PUT', '/mongodb/collections/customers/documents', { name: 'Ada 2', email: 'ada@example.com' })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.code).toBe(11000)
    const declaration = await call(ann, 'GET', '/mongodb/collections/customers/declaration')
    expect(declaration.body.indexes).toEqual([expect.objectContaining({ key: { email: 1 }, unique: true })])
  })
})

describe('steps 7 to 9: references, live updates, server code', () => {
  it('places an order through the Nitro route with the server collection, the customer is created once', async () => {
    const placed = await $fetch<Json>('/api/orders', { method: 'POST', headers: { authorization: `Bearer ${bob.token}` }, body: { name: 'Grace', email: 'grace@example.com', items: [{ product: 'pen', qty: 3, price: 2 }] } })
    expect(placed.insertedIds).toHaveLength(1)
    await $fetch('/api/orders', { method: 'POST', headers: { authorization: `Bearer ${bob.token}` }, body: { name: 'Grace', email: 'grace@example.com', items: [{ product: 'ink', qty: 1, price: 5 }] } })
    expect((await call(bob, 'GET', '/mongodb/collections/customers/documents?filter=email:%22grace@example.com%22')).body).toHaveLength(1)
    const invalid = await fetch('/api/orders', { method: 'POST', headers: { 'authorization': `Bearer ${bob.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Grace', email: 'grace@example.com', items: [] }) })
    expect(invalid.status).toBe(400)
  })

  it('expands the customer of each order, with the rights of the reader', async () => {
    const orders = await call(bob, 'GET', '/mongodb/collections/orders/documents?expand=customerId&sort=total')
    expect(orders.body.map((order: Json) => [order.customerId.name, order.total, order.createdBy])).toEqual([['Grace', 5, 'bob'], ['Grace', 6, 'bob']])
  })

  it('streams the changes of the orders, or tells the client to poll without a replica set', async () => {
    const response = await fetch(`${api}/mongodb/collections/orders/documents/watch?expand=customerId`, { headers: { authorization: `Bearer ${bob.token}` } })
    expect([200, 501]).toContain(response.status)
    await response.body?.cancel()
  })

  it('renders the page with the orders of the user on the server (decoded documents in the payload)', async () => {
    const html = await page(bob)
    expect(html).toContain('<span id="user">bob</span>')
    expect(html).toContain('Grace &lt;grace@example.com&gt;')
  })

  it('applies the migration of step 11 and checks the avatars by their content', async () => {
    const client = new MongoClient(mongoUrl)
    try {
      expect(await client.db(database).collection('mc_migrations').findOne({ _id: '2026-12-01-lowercase-emails' as never })).toMatchObject({ description: 'store the emails of the customers in lower case' })
    }
    finally {
      await client.close()
    }
    const upload = async (content: Uint8Array, fileName: string) => {
      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(content)]), fileName)
      form.append('metaData', JSON.stringify({ alt: 'Ann' }))
      return fetch(`${api}/mongodb/buckets/avatars/files`, { method: 'PUT', body: form, headers: { authorization: `Bearer ${ann.token}` } })
    }
    // a renamed program
    expect((await upload(new Uint8Array([0x4D, 0x5A, 0x90, 0x00]), 'ann.png')).status).toBe(415)
    const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0])
    const stored = await upload(png, 'ann.png')
    expect(stored.status).toBe(200)
    const id = (await stored.json() as { insertedIds: string[] }).insertedIds[0]
    expect((await call(bob, 'GET', `/mongodb/buckets/avatars/files/${id}`)).status).toBe(404)
    const link = await call(ann, 'POST', `/mongodb/buckets/avatars/files/${id}/link`, { expiresIn: '1h' })
    expect((await fetch(`${api}${(link.body as { url: string }).url}`)).status).toBe(200)
  })
})
