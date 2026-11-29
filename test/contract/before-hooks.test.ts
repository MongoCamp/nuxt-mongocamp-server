import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { WriteInterceptorPayloads } from '@sfxcode/mongocamp-server-core'
import { connectHooks, MongocampError } from '@sfxcode/mongocamp-server-core'
import { createHooks } from 'hookable'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, target, withDatabase } from './setup/target'

// 2.3.0 (plan 03 phases 2 to 4), 2.4.0 (plan 04 phase 5): before-hooks of the document writes, awaited after auth and body decoding, able to change or refuse a write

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

describe.runIf(isInProcess())('before-hooks of many-document writes and the import', () => {
  const collection = `before_hooks_many_${randomBytes(3).toString('hex')}`
  const documents = `/mongodb/collections/${collection}/documents`
  let server: ExtraServer
  let token: string

  const call = (method: string, path: string, body?: unknown, contentType = 'application/json') => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': contentType },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const stored = (filter: Record<string, unknown> = {}) => withDatabase(db => db.collection(collection).find(filter).sort({ n: 1 }).toArray())
  const hooked = async <T>(register: () => () => void, body: () => Promise<T>): Promise<T> => {
    const remove = register()
    try {
      return await body()
    }
    finally {
      remove()
    }
  }

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(collection).drop().catch(() => false))
    await server?.close()
  })

  it('stores the changes of an insert hook for every document of insertMany', async () => {
    let source: string | undefined
    const response = await hooked(() => server.core.interceptors.on('document:beforeInsert', (event) => {
      source = event.source
      event.documents.forEach((document, index) => {
        document.position = index
      })
    }), () => call('PUT', `${documents}/many/insert`, [{ n: 1, group: 'many' }, { n: 2, group: 'many' }]))
    expect(response.status).toBe(200)
    expect(source).toBe('insertMany')
    expect(await stored({ group: 'many' })).toMatchObject([{ n: 1, position: 0 }, { n: 2, position: 1 }])
  })

  it('answers 500 and writes nothing when an insert hook changes the number of documents', async () => {
    const response = await hooked(() => server.core.interceptors.on('document:beforeInsert', (event) => {
      event.documents.push({ n: 99, group: 'count' })
    }), () => call('PUT', `${documents}/many/insert`, [{ n: 3, group: 'count' }]))
    expect(response.status).toBe(500)
    expect(await stored({ group: 'count' })).toHaveLength(0)
  })

  it('uses the filter and update of an updateMany hook', async () => {
    await withDatabase(db => db.collection(collection).insertMany([{ n: 10, group: 'update', tenant: 'a' }, { n: 11, group: 'update', tenant: 'b' }]))
    const response = await hooked(() => server.core.interceptors.on('document:beforeUpdate', (event) => {
      expect(event.many).toBe(true)
      event.filter = { ...event.filter, tenant: 'a' }
      event.update = { ...event.update, $set: { ...(event.update.$set as object), checked: true } }
    }), () => call('PATCH', `${documents}/many/update`, { filter: { group: 'update' }, document: { done: true } }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ modifiedCount: 1 })
    expect(await stored({ group: 'update' })).toMatchObject([{ n: 10, done: true, checked: true }, { n: 11 }])
    expect((await stored({ n: 11 }))[0]).not.toHaveProperty('done')
  })

  it('keeps the documents whose deleteMany a hook refuses', async () => {
    await withDatabase(db => db.collection(collection).insertMany([{ n: 20, group: 'delete' }, { n: 21, group: 'delete' }]))
    const response = await hooked(() => server.core.interceptors.on('document:beforeDelete', (event) => {
      expect(event.many).toBe(true)
      throw MongocampError.forbidden('never deleted')
    }), () => call('DELETE', `${documents}/many/delete`, { group: 'delete' }))
    expect(response.status).toBe(403)
    expect(await stored({ group: 'delete' })).toHaveLength(2)
  })

  it('stores the changes of an insert hook in an import, and rolls the import back when it refuses', async () => {
    const lines = [{ n: 30, group: 'import' }, { n: 31, group: 'import' }].map(line => JSON.stringify(line)).join('\n')
    const sources: string[] = []
    const imported = await hooked(() => server.core.interceptors.on('document:beforeInsert', (event) => {
      sources.push(event.source)
      for (const document of event.documents) {
        document.imported = true
      }
    }), () => call('POST', `${documents}/import`, lines, 'text/plain'))
    expect(imported.status).toBe(200)
    expect(sources).toEqual(['import'])
    expect(await stored({ group: 'import' })).toMatchObject([{ n: 30, imported: true }, { n: 31, imported: true }])

    const refused = await hooked(() => server.core.interceptors.on('document:beforeInsert', () => {
      throw new MongocampError('refused by a hook', 422)
    }), () => call('POST', `${documents}/import`, JSON.stringify({ n: 32, group: 'refused' }), 'text/plain'))
    expect(refused.status).toBe(422)
    expect(await stored({ group: 'refused' })).toHaveLength(0)
  })
})

describe.runIf(isInProcess())('before-hooks as Nitro hooks', () => {
  it('runs mongocamp:document:beforeInsert of the host, stores its changes and answers its refusal', async () => {
    const server = await startExtraServer({}, { featureSwitches: false })
    const collection = `before_hooks_nitro_${randomBytes(3).toString('hex')}`
    // a Nitro app: nitroApp.hooks is a hookable instance
    const hooks = createHooks<Record<string, (event: WriteInterceptorPayloads['document:beforeInsert']) => void>>()
    hooks.hook('mongocamp:document:beforeInsert', (event) => {
      if (event.documents.some(document => document.refuse === true)) {
        throw new MongocampError('refused by a Nitro hook', 422)
      }
      for (const document of event.documents) {
        document.createdBy = event.user.userId
      }
    })
    const stop = await connectHooks(server.core, hooks)
    try {
      const token = await loginToken(adminCredentials, server.baseUrl)
      const insert = (body: unknown) => server.core.fetch(new Request(`http://localhost/mongodb/collections/${collection}/documents`, {
        method: 'PUT',
        headers: { ...bearer(token), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }))
      expect((await insert({ n: 1 })).status).toBe(200)
      expect((await insert({ n: 2, refuse: true })).status).toBe(422)
      const stored = await withDatabase(db => db.collection(collection).find().toArray())
      expect(stored).toMatchObject([{ n: 1, createdBy: adminCredentials.user }])
      stop()
      expect(server.core.interceptors.has('document:beforeInsert')).toBe(false)
    }
    finally {
      await withDatabase(db => db.collection(collection).drop().catch(() => false))
      await server.close()
    }
  })
})

// 2.4.0 (plan 04 phase 5): a delete hook can turn the delete into an update (`instead`)
describe.runIf(isInProcess())('delete instead', () => {
  const collection = `delete_instead_${randomBytes(3).toString('hex')}`
  const documents = `/mongodb/collections/${collection}/documents`
  let server: ExtraServer
  let token: string
  const deleteEvents: Array<{ softDeleted?: boolean, deletedCount?: number }> = []

  const call = (method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const stored = (filter: Record<string, unknown> = {}) => withDatabase(db => db.collection(collection).find(filter).toArray())

  beforeAll(async () => {
    server = await startExtraServer({}, {
      featureSwitches: false,
      on: { 'document:delete': (event) => { deleteEvents.push({ softDeleted: event.softDeleted, deletedCount: event.deleteResponse.deletedCount }) } },
    })
    server.core.interceptors.on('document:beforeDelete', (event) => {
      if (event.collectionName === collection) {
        event.instead = { update: { $set: { archived: true } } }
      }
    })
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(collection).drop().catch(() => false))
    await server?.close()
  })

  it('applies the update instead of deleting one document and answers as a delete', async () => {
    const id = new ObjectId()
    await withDatabase(db => db.collection(collection).insertOne({ _id: id, name: 'one' }))
    const response = await call('DELETE', `${documents}/${id.toHexString()}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ deletedCount: 1 })
    expect(await stored({ _id: id })).toMatchObject([{ name: 'one', archived: true }])
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(deleteEvents.at(-1)).toEqual({ softDeleted: true, deletedCount: 1 })
    expect((await call('DELETE', `${documents}/${new ObjectId().toHexString()}`)).status).toBe(404)
  })

  it('applies the update instead of deleting many documents, counting the matched ones', async () => {
    await withDatabase(db => db.collection(collection).insertMany([{ group: 'many', n: 1 }, { group: 'many', n: 2 }]))
    const response = await call('DELETE', `${documents}/many/delete`, { group: 'many' })
    expect(await response.json()).toMatchObject({ deletedCount: 2 })
    expect((await stored({ group: 'many', archived: true })).length).toBe(2)
  })

  it('deletes as before without instead', async () => {
    const id = new ObjectId()
    const other = `${collection}_plain`
    await withDatabase(db => db.collection(other).insertOne({ _id: id }))
    expect((await call('DELETE', `/mongodb/collections/${other}/documents/${id.toHexString()}`)).status).toBe(200)
    expect(await withDatabase(db => db.collection(other).countDocuments())).toBe(0)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(deleteEvents.at(-1)).toEqual({ softDeleted: undefined, deletedCount: 1 })
    await withDatabase(db => db.collection(other).drop().catch(() => false))
  })
})
