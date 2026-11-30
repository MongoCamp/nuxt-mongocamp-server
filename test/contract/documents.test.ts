import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { apis, geodata, isInProcess, loginToken, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/DocumentSuite.scala` and `tests/DocumentIdSuite.scala` (with collections of their own per run)

const suffix = randomBytes(3).toString('hex')
let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

describe('read documents (accounts)', () => {
  for (const who of ['admin', 'user'] as const) {
    it(`lists all documents as ${who}`, async () => {
      const api = apis({ accessToken: who === 'admin' ? adminToken : userToken }).documentApi
      const documents = await api.listDocuments({ collectionName: 'accounts' })
      expect(documents).toHaveLength(100)
      expect(Object.keys(documents[0]!)).toHaveLength(4)
      expect(documents[0]).toMatchObject({ name: 'Dieter Houston', currency: '$38.28', iban: 'PS706966638633086548675265681' })
      // relaxed Extended JSON by default since 2.0.0 (1.x: the hex string)
      expect(documents[0]!._id).toEqual({ $oid: expect.stringMatching(/^[0-9a-f]{24}$/) })
    })

    it(`lists filtered, sorted, projected and paged documents as ${who}`, async () => {
      const token = who === 'admin' ? adminToken : userToken
      const response = await call(token, 'GET', documentsPath('accounts', '?filter=iban:%20*PL*&sort=-currency&projection=name&rowsPerPage=2&page=2'))
      expect(response.body).toHaveLength(1)
      expect(Object.keys(response.body[0]).sort()).toEqual(['_id', 'name'])
      expect(response.body[0].name).toBe('Jameson Sexton')
      expect(response.headers.get('x-pagination-count-rows')).toBe('3')
    })

    it(`finds documents with a MongoDB filter as ${who}`, async () => {
      const token = who === 'admin' ? adminToken : userToken
      const api = apis({ accessToken: token }).documentApi
      expect(await api.find({ collectionName: 'accounts', mongoFindRequest: { filter: {}, sort: {}, projection: {} } })).toHaveLength(100)
      const response = await call(token, 'POST', documentsPath('accounts', '?rowsPerPage=2&page=2'), { filter: { iban: { $regex: 'PL' } }, sort: { currency: -1 }, projection: { name: 1 } })
      expect(response.body.map((document: Record<string, unknown>) => document.name)).toEqual(['Jameson Sexton'])
      expect(['x-pagination-rows-per-page', 'x-pagination-current-page', 'x-pagination-count-rows', 'x-pagination-count-pages'].map(name => response.headers.get(name)))
        .toEqual(['2', '2', '3', '2'])
    })
  }

  it('reads lists of numbers and documents', async () => {
    const users = await apis({ accessToken: userToken }).documentApi.find({ collectionName: 'users', mongoFindRequest: { filter: { email: 'varius.ultrices@icloud.net' }, sort: {}, projection: {} } })
    expect(users[0]!.list).toEqual([47, 3, 71])
    const roles = await apis({ accessToken: adminToken }).documentApi.find({ collectionName: 'mc_roles', mongoFindRequest: { filter: { name: 'adminRole' }, sort: {}, projection: {} } })
    expect(roles[0]!.collectionGrants).toEqual([
      { name: '*', read: true, write: true, administrate: true, grantType: 'COLLECTION' },
      { name: '*', read: true, write: true, administrate: true, grantType: 'BUCKET' },
    ])
  })
})

describe.each(['admin', 'user'] as const)('write documents as %s', (who) => {
  // the test user has the write grant for `test`
  const collection = who === 'admin' ? `documents_${suffix}` : 'test'
  let token: string
  let id: string
  let ids: string[]
  let marker: string

  beforeAll(() => {
    token = who === 'admin' ? adminToken : userToken
    marker = `${who}-${suffix}`
  })

  it('inserts one and many documents', async () => {
    const api = apis({ accessToken: token }).documentApi
    const one = await api.insert({ collectionName: collection, requestBody: { index: 1, hello: 'world', uuid: 'u', name: 'n', marker } })
    expect(one.wasAcknowledged).toBe(true)
    expect(one.insertedIds).toHaveLength(1)
    id = one.insertedIds![0]!
    const many = await api.insertMany({ collectionName: collection, requestBody: Array.from({ length: 11 }, (_, index) => ({ index, hello: 'world', marker })) })
    expect(many.insertedIds).toHaveLength(11)
    ids = many.insertedIds!
  })

  it('gets, partially updates and replaces a document', async () => {
    const api = apis({ accessToken: token }).documentApi
    const document = await api.getDocument({ collectionName: collection, documentId: id })
    expect(Object.keys(document)).toHaveLength(6)
    expect(document._id).toEqual({ $oid: id })
    const partial = await api.updateDocumentPartial({ collectionName: collection, documentId: id, requestBody: { hello: 'you', welcome: 'world' } })
    expect(partial).toEqual({ wasAcknowledged: true, upsertedIds: [id], matchedCount: 1, modifiedCount: 1 })
    expect(await api.getDocument({ collectionName: collection, documentId: id })).toMatchObject({ hello: 'you', welcome: 'world', index: 1 })
    const replaced = await api.update({ collectionName: collection, documentId: id, requestBody: { hello: 'web', welcome: 'you', marker } })
    expect(replaced).toEqual({ wasAcknowledged: true, upsertedIds: [id], matchedCount: 1, modifiedCount: 1 })
    expect(await api.getDocument({ collectionName: collection, documentId: id })).toEqual({ _id: { $oid: id }, hello: 'web', welcome: 'you', marker })
  })

  it('updates many documents and deletes one and many', async () => {
    const api = apis({ accessToken: token }).documentApi
    const updated = await api.updateMany({ collectionName: collection, updateRequest: { document: { newField: 'value' }, filter: { marker } } })
    expect(updated.matchedCount).toBe(12)
    expect(updated.modifiedCount).toBe(12)
    expect((await api._delete({ collectionName: collection, documentId: id })).deletedCount).toBe(1)
    const deleted = await api.deleteMany({ collectionName: collection, requestBody: { $or: ids.slice(0, 3).map(value => ({ _id: value })) } })
    expect(deleted).toEqual({ wasAcknowledged: true, deletedCount: 3 })
  })
})

describe('documents without grant', () => {
  const collection = 'notAllowedCollection'
  it.each<[string, string, unknown?]>([
    ['GET', ''],
    ['GET', '?filter=a:b'],
    ['POST', '', { filter: {}, sort: {}, projection: {} }],
    ['PUT', '', { a: 1 }],
    ['PUT', '/many/insert', [{ a: 1 }]],
    ['GET', '/507f1f77bcf86cd799439011'],
    ['PATCH', '/507f1f77bcf86cd799439011/partial', { a: 1 }],
    ['PATCH', '/507f1f77bcf86cd799439011', { a: 1 }],
    ['PATCH', '/many/update', { document: { a: 1 }, filter: {} }],
    ['DELETE', '/507f1f77bcf86cd799439011'],
    ['DELETE', '/many/delete', { a: 1 }],
  ])('%s %s answers 403 "user not authorized for collection"', async (method, path, body) => {
    const response = await call(userToken, method, documentsPath(collection, path), body)
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-message')).toBe('user not authorized for collection')
  })

  it('a read grant is no write grant (another database)', async () => {
    expect((await call(userToken, 'GET', documentsPath(geodata('locations'), '?rowsPerPage=10'))).status).toBe(200)
    expect((await call(userToken, 'PUT', documentsPath(geodata('locations')), { name: 'grantTest' })).status).toBe(403)
    expect((await call(userToken, 'GET', documentsPath(geodata('companies')))).status).toBe(403)
    expect((await call(userToken, 'GET', documentsPath('locations'))).status).toBe(403)
    expect((await call(userToken, 'GET', documentsPath('otherdb:accounts'))).status).toBe(403)
  })
})

describe('dates in documents (DocumentSuite)', () => {
  const collection = `createAndUpdate_${suffix}`
  it('keeps a date of an ISO instant through insert and replace', async () => {
    const api = apis({ accessToken: adminToken }).documentApi
    const document = { number: 1234, metaData: { createdBy: 'x', created: '2023-04-12T16:32:01.452Z' }, list: [123, 456] }
    const id = (await api.insert({ collectionName: collection, requestBody: document })).insertedIds![0]!
    const inserted = await api.getDocument({ collectionName: collection, documentId: id })
    expect(inserted).toMatchObject({ number: 1234, metaData: { created: { $date: '2023-04-12T16:32:01.452Z' } }, list: [123, 456] })
    const replaced = await api.update({ collectionName: collection, documentId: id, requestBody: { ...document, number: 5678, list: ['hello', 'world'] } })
    expect(replaced.upsertedIds).toEqual([id])
    expect(await api.getDocument({ collectionName: collection, documentId: id })).toMatchObject({ number: 5678, list: ['hello', 'world'] })
    if (isInProcess()) {
      const stored = await withDatabase(db => db.collection(collection).findOne({}))
      expect((stored!.metaData as Record<string, unknown>).created).toBeInstanceOf(Date)
    }
  })
})

describe('any value as id (DocumentIdSuite)', () => {
  const collection = `idTest_${suffix}`
  const hexId = '507f1f77bcf86cd799439011'
  const find = async (filter: Record<string, unknown>) =>
    (await call(adminToken, 'POST', documentsPath(collection), { filter, sort: {}, projection: {} })).body as Array<Record<string, unknown>>
  // an ObjectId is {"$oid": ...} in the relaxed default
  const idText = (id: unknown) => (id && typeof id === 'object' && '$oid' in id ? String(id.$oid) : String(id))
  const ids = async (filter: Record<string, unknown>) => new Set((await find(filter)).map(document => idText(document._id)))

  it('inserts documents with string, number and ObjectId ids', async () => {
    expect((await call(adminToken, 'PUT', documentsPath(collection), { _id: 'doc-a', name: 'a' })).body.insertedIds).toEqual(['doc-a'])
    const many = await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), [{ _id: 'doc-b' }, { _id: 42 }, { _id: hexId }, { name: 'generated' }])
    expect(many.body.insertedIds).toHaveLength(4)
    expect(many.body.insertedIds).toEqual(expect.arrayContaining(['doc-b', '42', hexId]))
  })

  it('gets and updates a document with a string id', async () => {
    expect((await call(adminToken, 'GET', documentsPath(collection, '/doc-a'))).body._id).toBe('doc-a')
    const partial = await call(adminToken, 'PATCH', documentsPath(collection, '/doc-a/partial'), { partial: 1 })
    expect(partial.body).toEqual({ wasAcknowledged: true, upsertedIds: ['doc-a'], modifiedCount: 1, matchedCount: 1 })
    expect((await call(adminToken, 'PATCH', documentsPath(collection, '/doc-a'), { name: 'a', replaced: true })).body.upsertedIds).toEqual(['doc-a'])
    expect((await call(adminToken, 'GET', documentsPath(collection, '/doc-a'))).body.replaced).toBe(true)
  })

  it('filters on _id with $in, $oid and $eq', async () => {
    expect(await ids({ _id: { $in: ['doc-a', 'doc-b'] } })).toEqual(new Set(['doc-a', 'doc-b']))
    expect(await ids({ _id: { $oid: hexId } })).toEqual(new Set([hexId]))
    expect(await ids({ _id: { $in: [hexId, 'doc-a'] } })).toEqual(new Set([hexId, 'doc-a']))
    expect(await ids({ _id: { $eq: 'doc-b' } })).toEqual(new Set(['doc-b']))
    expect(await ids({ _id: hexId })).toEqual(new Set([hexId]))
    expect(await ids({ $or: [{ _id: 'doc-a' }, { _id: hexId }] })).toEqual(new Set(['doc-a', hexId]))
    expect(await find({ _id: { $in: ['abc', 'not-an-object-id'] } })).toHaveLength(0)
  })

  it('answers a write to a document that does not exist with 404 (2.0.0, 1.x answered the counts 0)', async () => {
    for (const [method, path, body] of [['DELETE', '/no-such-doc', undefined], ['PATCH', '/no-such-doc', { a: 1 }], ['PATCH', '/no-such-doc/partial', { a: 1 }]] as const) {
      const response = await call(adminToken, method, documentsPath(collection, path), body)
      expect([response.status, response.body.msg], `${method} ${path}`).toEqual([404, 'could not find document'])
    }
    // the many routes keep answering with their counts
    expect((await call(adminToken, 'DELETE', documentsPath(collection, '/many/delete'), { _id: 'no-such-doc' })).body.deletedCount).toBe(0)
  })

  it('finds an ObjectId by a Lucene filter, _id:* does not fail', async () => {
    expect((await call(adminToken, 'GET', documentsPath(collection, `?filter=_id:${hexId}`))).body.map((document: Record<string, unknown>) => idText(document._id))).toEqual([hexId])
    expect((await call(adminToken, 'GET', documentsPath(collection, `?filter=_id:"${hexId}"`))).body.map((document: Record<string, unknown>) => idText(document._id))).toEqual([hexId])
    expect((await call(adminToken, 'GET', documentsPath(collection, '?filter=_id:*'))).status).toBe(200)
  })

  it('answers an empty insert list with 400 and a duplicate id with 409', async () => {
    const empty = await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), [])
    expect(empty.status).toBe(400)
    expect(empty.headers.get('x-error-message')).toContain('empty')
    await call(adminToken, 'PUT', documentsPath(collection), { _id: 'doc-dup' })
    expect((await call(adminToken, 'PUT', documentsPath(collection), { _id: 'doc-dup' })).status).toBe(409)
    expect((await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), [{ _id: 'doc-dup' }])).status).toBe(409)
  })

  it('refuses an empty filter for update many and delete many unless matchAll is set', async () => {
    const before = (await find({})).length
    const update = await call(adminToken, 'PATCH', documentsPath(collection, '/many/update'), { document: { touched: true }, filter: {} })
    expect(update.status).toBe(400)
    expect(update.headers.get('x-error-code')).toBe('4003')
    expect((await call(adminToken, 'DELETE', documentsPath(collection, '/many/delete'), {})).status).toBe(400)
    expect((await find({ touched: true })).length).toBe(0)
    expect((await call(adminToken, 'PATCH', documentsPath(collection, '/many/update?matchAll=true'), { document: { touched: true }, filter: {} })).body.matchedCount).toBe(before)
    expect((await call(adminToken, 'DELETE', documentsPath(collection, '/many/delete?matchAll=true'), {})).body.deletedCount).toBe(before)
    expect(await find({})).toHaveLength(0)
  })

  it('finds a document with a number as id by the id in the path', async () => {
    await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), '[{"_id": 98765, "n": 1}, {"_id": 98766, "n": 2}, {"_id": 1.5, "n": 3}, {"_id": "98767", "n": 4}]')
    for (const [id, n] of [['98765', 1], ['98766', 2], ['1.5', 3], ['98767', 4]] as const) {
      expect((await call(adminToken, 'GET', documentsPath(collection, `/${id}`))).body.n, id).toBe(n)
    }
    expect((await call(adminToken, 'PATCH', documentsPath(collection, '/98765/partial'), { x: 1 })).body.modifiedCount).toBe(1)
    expect((await call(adminToken, 'PATCH', documentsPath(collection, '/98766'), { n: 22 })).body.matchedCount).toBe(1)
    expect((await call(adminToken, 'GET', documentsPath(collection, '/98766'))).body.n).toBe(22)
    for (const id of ['98765', '98766', '1.5', '98767']) {
      expect((await call(adminToken, 'DELETE', documentsPath(collection, `/${id}`))).body.deletedCount, id).toBe(1)
    }
    expect((await call(adminToken, 'GET', documentsPath(collection, '/98765'))).status).toBe(404)
  })
})
