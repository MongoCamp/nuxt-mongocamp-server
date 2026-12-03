import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.10.0 (plan 10 phases 4-5): field rules — hidden fields on every answer, no probing by filters, refused writes

describe.runIf(isInProcess())('field rules', () => {
  const suffix = randomBytes(3).toString('hex')
  const staff = `fields_staff_${suffix}`
  const reviews = `fields_reviews_${suffix}`
  const hrRole = `fields_hr_${suffix}`
  const otherRole = `fields_other_${suffix}`
  const alice = { user: `fields_alice_${suffix}`, password: 'fields-alice-password' }
  const bob = { user: `fields_bob_${suffix}`, password: 'fields-bob-password' }
  const annId = new ObjectId()
  let server: ExtraServer
  const tokens: Record<string, string> = {}

  const call = (who: string, method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(tokens[who]!), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`
  const json = async (response: Response) => {
    expect(response.status).toBe(200)
    return response.json()
  }
  const stored = () => withDatabase(db => db.collection(staff).findOne({ _id: annId }))

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    const schema = z.looseObject({ _id: z.instanceof(ObjectId).optional(), name: z.string() })
    await server.core.use(collections([
      defineMongocampCollection({
        name: staff,
        schema,
        versioned: true,
        fields: {
          'salary': { read: [hrRole], write: [hrRole] },
          'address.street': { read: [hrRole] },
          'status': { write: [hrRole] },
        },
      }),
      defineMongocampCollection({ name: reviews, schema, refs: { staffId: staff } }),
    ]))
    tokens.admin = await loginToken(adminCredentials, server.baseUrl)
    const grants = [staff, reviews].map(name => ({ name, read: true, write: true, administrate: false, grantType: 'COLLECTION' }))
    for (const role of [hrRole, otherRole]) {
      expect((await call('admin', 'PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: grants })).status).toBe(200)
    }
    for (const [key, credentials, role] of [['alice', alice, hrRole], ['bob', bob, otherRole]] as const) {
      expect((await call('admin', 'PUT', '/admin/users', { userId: credentials.user, password: credentials.password, roles: [role] })).status).toBe(200)
      tokens[key] = await loginToken(credentials, server.baseUrl)
    }
    await withDatabase(async (db) => {
      await db.collection(staff).insertOne({ _id: annId, name: 'ann', salary: 100, status: 'active', address: { street: 'Main 1', city: 'Berlin' }, _v: 0 })
      await db.collection(reviews).insertOne({ name: 'review', staffId: annId })
    })
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [staff, reviews]) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    for (const credentials of [alice, bob]) {
      await call('admin', 'DELETE', `/admin/users/${credentials.user}`).catch(() => undefined)
    }
    for (const role of [hrRole, otherRole]) {
      await call('admin', 'DELETE', `/admin/roles/${role}`).catch(() => undefined)
    }
    await server?.close()
  })

  it('removes hidden fields from list, find, search, get, export, aggregate and expand', async () => {
    const hiddenFor = (document: Record<string, unknown>) => {
      expect(document).not.toHaveProperty('salary')
      expect(document.address).toEqual({ city: 'Berlin' })
    }
    hiddenFor((await json(await call('bob', 'GET', documents(staff))))[0])
    hiddenFor((await json(await call('bob', 'POST', documents(staff), { filter: {}, sort: {}, projection: {} })))[0])
    hiddenFor((await json(await call('bob', 'POST', `${documents(staff)}/search`, { filter: '' })))[0])
    hiddenFor(await json(await call('bob', 'GET', `${documents(staff)}/${annId.toHexString()}`)))
    hiddenFor(JSON.parse((await (await call('bob', 'GET', `${documents(staff)}/export?format=ndjson`)).text()).trim()))
    expect(await (await call('bob', 'GET', `${documents(staff)}/export?format=csv`)).text()).not.toMatch(/salary|street|Main 1/)
    hiddenFor((await json(await call('bob', 'POST', `/mongodb/collections/${staff}/aggregate`, { pipeline: [{ stage: 'match', value: {} }] })))[0])
    hiddenFor(((await json(await call('bob', 'GET', `${documents(reviews)}?expand=staffId`)))[0]).staffId)
    // the hr role and administrators see everything
    expect((await json(await call('alice', 'GET', `${documents(staff)}/${annId.toHexString()}`)))).toMatchObject({ salary: 100, address: { street: 'Main 1' } })
    expect((await json(await call('admin', 'GET', documents(staff))))[0]).toMatchObject({ salary: 100 })
  })

  it('refuses filters, sorts, projections and distinct on a hidden field, and aggregations cannot read it', async () => {
    const refused = async (response: Response) => {
      expect(response.status).toBe(403)
      expect(response.headers.get('x-error-code')).toBe('4033')
    }
    await refused(await call('bob', 'GET', `${documents(staff)}?filter=salary:[50 TO *]`))
    await refused(await call('bob', 'GET', `${documents(staff)}?sort=-salary`))
    await refused(await call('bob', 'GET', `${documents(staff)}?filter=address.street:Main*`))
    await refused(await call('bob', 'POST', documents(staff), { filter: {}, sort: {}, projection: { pay: '$salary' } }))
    await refused(await call('bob', 'GET', `${documents(staff)}/count?filter=salary:100`))
    await refused(await call('bob', 'GET', `${documents(staff)}/export?format=ndjson&sort=salary`))
    await refused(await call('bob', 'POST', `/mongodb/collections/${staff}/distinct/salary`))
    const grouped = await json(await call('bob', 'POST', `/mongodb/collections/${staff}/aggregate`, { pipeline: [{ stage: 'group', value: { _id: '$salary' } }] }))
    expect(grouped).toEqual([{ _id: null }])
    expect((await call('alice', 'GET', `${documents(staff)}?filter=salary:[50 TO *]`)).status).toBe(200)
  })

  it('refuses writes of fields the caller may not write', async () => {
    const insert = await call('bob', 'PUT', documents(staff), { name: 'eve', salary: 1 })
    expect(insert.status).toBe(403)
    expect((await insert.json()).issues).toEqual([{ path: 'salary', message: 'not writable for this user' }])
    expect((await call('bob', 'PUT', `${documents(staff)}/many/insert`, [{ name: 'eve' }, { name: 'eve', status: 'x' }])).status).toBe(403)
    expect((await call('bob', 'PATCH', `${documents(staff)}/${annId.toHexString()}/partial`, { salary: 1 })).status).toBe(403)
    expect((await call('bob', 'PATCH', `${documents(staff)}/many/update`, { filter: { name: 'ann' }, document: { status: 'gone' } })).status).toBe(403)
    expect(await stored()).toMatchObject({ salary: 100, status: 'active' })
    expect((await call('bob', 'PUT', documents(staff), { name: 'eve' })).status).toBe(200)
  })

  it('keeps hidden and unwritable fields on a replace that leaves them out, refuses a changed unwritable value', async () => {
    const read = await json(await call('bob', 'GET', `${documents(staff)}/${annId.toHexString()}`))
    expect((await call('bob', 'PATCH', `${documents(staff)}/${annId.toHexString()}`, { ...read, name: 'ann b.' })).status).toBe(200)
    expect(await stored()).toMatchObject({ name: 'ann b.', salary: 100, status: 'active', address: { street: 'Main 1', city: 'Berlin' } })
    const current = await json(await call('bob', 'GET', `${documents(staff)}/${annId.toHexString()}`))
    expect((await call('bob', 'PATCH', `${documents(staff)}/${annId.toHexString()}`, { ...current, status: 'fired' })).status).toBe(403)
    expect((await call('alice', 'PATCH', `${documents(staff)}/${annId.toHexString()}/partial`, { salary: 120, _v: current._v })).status).toBe(200)
    expect(await stored()).toMatchObject({ salary: 120 })
  })

  it('answers a version conflict without the hidden fields', async () => {
    const response = await call('bob', 'PATCH', `${documents(staff)}/${annId.toHexString()}/partial`, { name: 'late', _v: 0 })
    expect(response.status).toBe(409)
    const { current } = await response.json()
    expect(current).toMatchObject({ name: 'ann b.' })
    expect(current).not.toHaveProperty('salary')
    expect(current.address).toEqual({ city: 'Berlin' })
  })
})
