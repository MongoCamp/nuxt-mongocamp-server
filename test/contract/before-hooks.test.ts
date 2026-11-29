import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { WriteInterceptorPayloads } from '@sfxcode/mongocamp-server-core'
import { MongocampError } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, target, withDatabase } from './setup/target'

// 2.3.0 (plan 03 phase 2): before-hooks of the single-document writes, awaited after auth and body decoding, able to change or refuse a write

describe.runIf(isInProcess())('before-hooks of single-document writes', () => {
  const collection = `before_hooks_${randomBytes(3).toString('hex')}`
  const documents = `/mongodb/collections/${collection}/documents`
  const seen: { insert?: WriteInterceptorPayloads['document:beforeInsert'], replace?: unknown } = {}
  let server: ExtraServer
  let token: string

  const call = (method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const stored = (filter: Record<string, unknown> = {}) => withDatabase(db => db.collection(collection).find(filter).toArray())

  beforeAll(async () => {
    server = await startExtraServer({}, {
      featureSwitches: false,
      // registered by the server option, before the start
      intercept: {
        'document:beforeInsert': (event) => {
          seen.insert = structuredClone(event)
          if (event.documents.some(document => document.refuse === true)) {
            throw new MongocampError('refused by a hook', 422)
          }
          for (const document of event.documents) {
            document.createdBy = event.user.userId
          }
        },
      },
    })
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(collection).drop().catch(() => false))
    await server?.close()
  })

  it('stores the changes of an insert hook and hands it user and database', async () => {
    const response = await call('PUT', documents, { name: 'a' })
    expect(response.status).toBe(200)
    expect(seen.insert).toMatchObject({ collectionName: collection, databaseName: target().database, source: 'insert', documents: [{ name: 'a' }] })
    expect(seen.insert?.user.userId).toBe(adminCredentials.user)
    expect(await stored({ name: 'a' })).toMatchObject([{ name: 'a', createdBy: adminCredentials.user }])
  })

  it('answers the status of a refusing hook and writes nothing', async () => {
    const response = await call('PUT', documents, { name: 'b', refuse: true })
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ msg: 'refused by a hook' })
    expect(await stored({ name: 'b' })).toHaveLength(0)
  })

  it('hands a replace hook the decoded driver values and stores its changes', async () => {
    const id = new ObjectId()
    await withDatabase(db => db.collection(collection).insertOne({ _id: id, name: 'c' }))
    const remove = server.core.interceptors.on('document:beforeReplace', (event) => {
      seen.replace = event.document.when
      event.document.replacedBy = event.user.userId
    })
    try {
      const response = await call('PATCH', `${documents}/${id.toHexString()}`, { name: 'c2', when: { $date: '2026-01-02T03:04:05Z' } })
      expect(response.status).toBe(200)
      expect(seen.replace).toBeInstanceOf(Date)
      expect(await stored({ _id: id })).toMatchObject([{ name: 'c2', when: new Date('2026-01-02T03:04:05Z'), replacedBy: adminCredentials.user }])
    }
    finally {
      remove()
    }
  })

  it('refuses a replace hook that changes the _id', async () => {
    const id = new ObjectId()
    await withDatabase(db => db.collection(collection).insertOne({ _id: id, name: 'd' }))
    const remove = server.core.interceptors.on('document:beforeReplace', (event) => {
      event.document._id = new ObjectId()
    })
    try {
      const response = await call('PATCH', `${documents}/${id.toHexString()}`, { name: 'd2' })
      expect(response.status).toBe(400)
      expect(await stored({ _id: id })).toMatchObject([{ name: 'd' }])
    }
    finally {
      remove()
    }
  })

  it('uses the filter of a partial update hook', async () => {
    const id = new ObjectId()
    await withDatabase(db => db.collection(collection).insertOne({ _id: id, name: 'e', tenant: 'a' }))
    const remove = server.core.interceptors.on('document:beforeUpdate', (event) => {
      expect(event.many).toBe(false)
      expect(event.update).toEqual({ $set: { name: 'e2' } })
      event.filter = { ...event.filter, tenant: 'b' }
    })
    try {
      // the hook narrows the filter to another tenant: nothing matches
      expect((await call('PATCH', `${documents}/${id.toHexString()}/partial`, { name: 'e2' })).status).toBe(404)
      expect(await stored({ _id: id })).toMatchObject([{ name: 'e' }])
    }
    finally {
      remove()
    }
    expect((await call('PATCH', `${documents}/${id.toHexString()}/partial`, { name: 'e2' })).status).toBe(200)
    expect(await stored({ _id: id })).toMatchObject([{ name: 'e2' }])
  })

  it('keeps a document whose delete a hook refuses', async () => {
    const id = new ObjectId()
    await withDatabase(db => db.collection(collection).insertOne({ _id: id, name: 'f' }))
    const remove = server.core.interceptors.on('document:beforeDelete', (event) => {
      expect(event.many).toBe(false)
      throw MongocampError.forbidden('never deleted')
    })
    try {
      const response = await call('DELETE', `${documents}/${id.toHexString()}`)
      expect(response.status).toBe(403)
      expect(await stored({ _id: id })).toHaveLength(1)
    }
    finally {
      remove()
    }
    expect((await call('DELETE', `${documents}/${id.toHexString()}`)).status).toBe(200)
    expect(await stored({ _id: id })).toHaveLength(0)
  })
})
