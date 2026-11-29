import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MongocampError } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.3.0 (plan 03 phase 5): a document that is not valid is answered with 400 and its fields in `issues`, whether the validator of the
// collection (code 121) or a before-hook (MongocampError.validation, code 4010) refuses it

describe.runIf(isInProcess())('validation errors with issues', () => {
  const collection = `validation_errors_${randomBytes(3).toString('hex')}`
  const documents = `/mongodb/collections/${collection}/documents`
  let server: ExtraServer
  let token: string

  const call = (method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  beforeAll(async () => {
    await withDatabase(db => db.createCollection(collection, { validator: { $jsonSchema: { required: ['name'], properties: { qty: { bsonType: ['int', 'long'], minimum: 1 } } } } }))
    server = await startExtraServer({}, { featureSwitches: false })
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(collection).drop().catch(() => false))
    await server?.close()
  })

  it('answers an insert that the validator refuses with code 121 and the fields', async () => {
    const response = await call('PUT', documents, { qty: 0 })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 121, issues: [{ path: 'qty', message: 'minimum: comparison failed (expected minimum 1)' }, { path: 'name', message: 'is required' }] })
  })

  it('names the position of the document in an ordered insertMany', async () => {
    const response = await call('PUT', `${documents}/many/insert`, [{ name: 'a' }, { name: 'b', qty: 'many' }])
    expect(response.status).toBe(400)
    expect((await response.json()).issues).toEqual([{ path: '[1].qty', message: 'bsonType: type did not match (expected bsonType int|long)' }])
  })

  it('answers a partial update that the validator refuses with the fields', async () => {
    const id = new ObjectId()
    await withDatabase(db => db.collection(collection).insertOne({ _id: id, name: 'c', qty: 2 }))
    const response = await call('PATCH', `${documents}/${id.toHexString()}/partial`, { qty: -1 })
    expect(response.status).toBe(400)
    expect((await response.json()).issues).toEqual([{ path: 'qty', message: 'minimum: comparison failed (expected minimum 1)' }])
  })

  it('answers a replace that changes the _id with 400', async () => {
    const id = new ObjectId()
    await withDatabase(db => db.collection(collection).insertOne({ _id: id, name: 'd' }))
    const response = await call('PATCH', `${documents}/${id.toHexString()}`, { _id: { $oid: new ObjectId().toHexString() }, name: 'd2' })
    expect(response.status).toBe(400)
    expect(await response.json()).not.toHaveProperty('issues')
  })

  it('answers the issues of a before-hook with code 4010', async () => {
    const remove = server.core.interceptors.on('document:beforeInsert', (event) => {
      const issues = event.documents.flatMap((document, index) => (typeof document.name === 'string' && document.name.length >= 3 ? [] : [{ path: `[${index}].name`, message: 'needs at least 3 characters' }]))
      if (issues.length > 0) {
        throw MongocampError.validation(issues)
      }
    })
    try {
      const response = await call('PUT', `${documents}/many/insert`, [{ name: 'long enough' }, { name: 'x' }])
      expect(response.status).toBe(400)
      expect(response.headers.get('x-error-code')).toBe('4010')
      expect(await response.json()).toEqual({ code: 4010, msg: 'the document is not valid', additionalInfo: '', issues: [{ path: '[1].name', message: 'needs at least 3 characters' }] })
    }
    finally {
      remove()
    }
  })
})
