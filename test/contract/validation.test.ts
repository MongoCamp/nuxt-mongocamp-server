import { randomBytes } from 'node:crypto'
import { Int32, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.3.0 (plan 03 phase 7): the documents written through the API to a declared collection are validated with its Standard Schema

describe.runIf(isInProcess())('validation of declared collections', () => {
  const suffix = randomBytes(3).toString('hex')
  const strict = `validated_orders_${suffix}`
  const lenient = `validated_drafts_${suffix}`
  const undeclared = `validated_free_${suffix}`
  const order = z.object({
    _id: z.instanceof(ObjectId).optional(),
    customer: z.string(),
    qty: z.int().min(1).default(1),
  })
  const warnings: string[] = []
  let server: ExtraServer
  let token: string

  const call = (method: string, path: string, body?: unknown, contentType = 'application/json') => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': contentType },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`
  const stored = (collection: string, filter: Record<string, unknown> = {}) => withDatabase(db => db.collection(collection).find(filter, { promoteValues: false }).toArray())

  beforeAll(async () => {
    server = await startExtraServer({}, {
      featureSwitches: false,
      logger: { info: () => {}, warn: message => warnings.push(message), error: () => {} },
    })
    await server.core.use(collections([
      defineMongocampCollection({ name: strict, schema: order, validation: 'error' }),
      defineMongocampCollection({ name: lenient, schema: order }),
    ]))
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [strict, lenient, undeclared]) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    await server?.close()
  })

  it('stores a valid document as the schema returns it: default applied, whole numbers as int', async () => {
    expect((await call('PUT', documents(strict), { customer: 'a' })).status).toBe(200)
    expect((await call('PUT', documents(strict), { customer: 'b', qty: 3 })).status).toBe(200)
    const [a, b] = await stored(strict, { customer: { $in: ['a', 'b'] } })
    expect(a).toMatchObject({ customer: 'a', qty: new Int32(1) })
    // the API stores whole numbers as long elsewhere; the number of the schema is written as int by the driver
    expect(b!.qty).toBeInstanceOf(Int32)
  })

  it('refuses an invalid document with 400 and its issues', async () => {
    const response = await call('PUT', documents(strict), { customer: 7, qty: 0 })
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body).toMatchObject({ code: 4010, msg: `the document does not match the schema of the collection ${strict}` })
    expect(body.issues.map((issue: { path: string }) => issue.path).sort()).toEqual(['customer', 'qty'])
  })

  it('stores nothing of an insertMany with one invalid document, naming its position', async () => {
    const response = await call('PUT', `${documents(strict)}/many/insert`, [{ customer: 'many1' }, { customer: 'many2', qty: -1 }])
    expect(response.status).toBe(400)
    expect((await response.json()).issues).toMatchObject([{ path: '[1].qty' }])
    expect(await stored(strict, { customer: /^many/ })).toHaveLength(0)
  })

  it('rolls back an import with an invalid line, naming the line', async () => {
    const lines = [{ customer: 'imp1' }, { customer: 'imp2' }, { customer: 'imp3', qty: 'x' }].map(line => JSON.stringify(line)).join('\n')
    const response = await call('POST', `${documents(strict)}/import`, lines, 'text/plain')
    expect(response.status).toBe(400)
    expect((await response.json()).issues).toMatchObject([{ path: '[3].qty' }])
    expect(await stored(strict, { customer: /^imp/ })).toHaveLength(0)
  })

  it('validates a replace, not an operator update (the validator of MongoDB covers that)', async () => {
    const id = new ObjectId()
    await withDatabase(db => db.collection(strict).insertOne({ _id: id, customer: 'r', qty: 1 }))
    expect((await call('PATCH', `${documents(strict)}/${id.toHexString()}`, { customer: 5 })).status).toBe(400)
    expect((await call('PATCH', `${documents(strict)}/${id.toHexString()}`, { customer: 'r2' })).status).toBe(200)
    expect(await stored(strict, { _id: id })).toMatchObject([{ customer: 'r2', qty: new Int32(1) }])
    expect((await call('PATCH', `${documents(strict)}/${id.toHexString()}/partial`, { qty: -5 })).status).toBe(200)
  })

  it('stores an invalid document in mode warn and logs it', async () => {
    warnings.length = 0
    expect((await call('PUT', documents(lenient), { customer: 9 })).status).toBe(200)
    expect(await stored(lenient, { customer: 9 })).toHaveLength(1)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(lenient)
  })

  it('leaves undeclared collections alone', async () => {
    expect((await call('PUT', documents(undeclared), { customer: 9, anything: true })).status).toBe(200)
  })
})
