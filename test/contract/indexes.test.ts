import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { apis, isInProcess, loginToken, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/IndexSuite.scala`, `IndexCreateSuite.scala`, `IndexDetailsSuite.scala` and `IndexStatsSuite.scala`

const suffix = randomBytes(3).toString('hex')
let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

const indexPath = (collection: string, rest = '') => `/mongodb/collections/${encodeURIComponent(collection)}/index${rest}`
type Info = { name: string, keys: Array<{ field: string, direction: string }>, unique: boolean, sparse: boolean, hidden: boolean, partialFilterExpression: Record<string, unknown> | null, collation: Record<string, unknown> | null, weights: Record<string, number> | null, defaultLanguage: string | null }
const details = async (collection: string): Promise<Record<string, Info>> =>
  Object.fromEntries(((await call(adminToken, 'GET', indexPath(collection, '/details'))).body as Info[]).map(index => [index.name, index]))

describe('indexes (IndexSuite)', () => {
  const collection = `indexTest_${suffix}`
  const admin = () => apis({ accessToken: adminToken }).indexApi

  it('creates the kinds of indexes and lists them', async () => {
    const complex = await admin().createIndex({ collectionName: collection, indexCreateRequest: { keys: { fullIndex: -1, secondParamIndex: -1 }, indexOptionsRequest: { name: 'complexIndex', background: false, unique: true } } })
    expect(complex.name).toBe('complexIndex')
    const index = await admin().index({ collectionName: collection, indexName: 'complexIndex' })
    expect([index.name, index.unique]).toEqual(['complexIndex', true])
    expect((await admin().createUniqueIndex({ collectionName: collection, fieldName: 'uniqueField' })).name).toBe('uniqueField_1')
    expect((await admin().createTextIndex({ collectionName: collection, fieldName: 'textField', indexOptionsRequest: { defaultLanguage: 'de' } })).name).toBe('textField_text')
    expect((await admin().createIndexForField({ collectionName: collection, fieldName: 'fieldName', sortAscending: false })).name).toBe('fieldName_-1')
    expect((await admin().createExpiringIndex({ collectionName: collection, fieldName: 'expiration', duration: '90s', sortAscending: false })).name).toBe('expiration_-1')
    const list = await admin().listIndices({ collectionName: collection })
    expect(list).toHaveLength(6)
    expect(list.find(entry => entry.name === 'expiration_-1')).toMatchObject({ expire: true, expireAfterSeconds: 90 })
  })

  it('answers an index that does not exist with 404 and drops an index', async () => {
    // 2.0.0: 404 like dropping a missing index (1.x answered 200 null)
    const missing = await call(adminToken, 'GET', indexPath(collection, '/missing'))
    expect([missing.status, missing.headers.get('x-error-code'), missing.body.msg]).toEqual([404, '27', 'index not found with name [missing]'])
    expect((await call(adminToken, 'DELETE', indexPath(collection, '/fieldName_-1'))).body).toEqual({ dropped: true })
    const dropMissing = await call(adminToken, 'DELETE', indexPath(collection, '/fieldName_-1'))
    expect([dropMissing.status, dropMissing.headers.get('x-error-code'), dropMissing.body.msg]).toEqual([404, '27', 'index not found with name [fieldName_-1]'])
  })

  it.each<[string, string, unknown?]>([
    ['PUT', '', { keys: { a: -1 } }],
    ['GET', '/complexIndex'],
    ['PUT', '/field/uniqueField/unique'],
    ['PUT', '/field/textField/text', { defaultLanguage: 'de' }],
    ['PUT', '/field/fieldName?sortAscending=false'],
    ['PUT', '/field/expiration/90s/expiring'],
    ['GET', ''],
  ])('%s %s needs the administrate grant', async (method, path, body) => {
    const response = await call(userToken, method, indexPath(collection, path), body)
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-message')).toBe('user not authorized for collection')
  })
})

describe('create indexes (IndexCreateSuite)', () => {
  const collection = `indexCreate_${suffix}`
  const create = (body: unknown, token = adminToken, name = collection) => call(token, 'PUT', indexPath(name), body)

  beforeAll(async () => {
    await call(adminToken, 'PUT', documentsPath(collection), { a: 1, category: 'x', t1: 'a', t2: 'b' })
  })

  it('creates ordered keys in their order', async () => {
    const keys = [['c', '1'], ['b', '-1'], ['a', '1'], ['z', '1'], ['y', '1'], ['x', '-1']]
    expect((await create({ orderedKeys: keys.map(([field, direction]) => ({ field, direction })), indexOptionsRequest: { name: 'six' } })).status).toBe(200)
    expect((await details(collection)).six!.keys.map(key => [key.field, key.direction])).toEqual(keys)
  })

  it('creates a compound text index with weights and a default language', async () => {
    const response = await create({
      orderedKeys: [{ field: 'category', direction: '1' }, { field: 't1', direction: 'text' }, { field: 't2', direction: 'text' }],
      indexOptionsRequest: { name: 'texts', weights: { t1: 5, t2: 1 }, defaultLanguage: 'german' },
    })
    expect(response.status).toBe(200)
    const text = (await details(collection)).texts!
    expect(text.keys.map(key => [key.field, key.direction])).toEqual([['category', '1'], ['t1', 'text'], ['t2', 'text']])
    expect(text.weights).toEqual({ t1: 5, t2: 1 })
    expect(text.defaultLanguage).toBe('german')
  })

  it('creates the options sparse, hidden, partial filter and collation', async () => {
    expect((await create({ orderedKeys: [{ field: 'a', direction: '1' }], indexOptionsRequest: { name: 'withOptions', sparse: true, hidden: true, collation: { locale: 'de', strength: 2 } } })).status).toBe(200)
    expect((await create({ orderedKeys: [{ field: 'b', direction: '1' }], indexOptionsRequest: { name: 'partialIndex', partialFilterExpression: { b: { $gt: 1 } } } })).status).toBe(200)
    const all = await details(collection)
    expect([all.withOptions!.sparse, all.withOptions!.hidden, all.withOptions!.collation?.locale]).toEqual([true, true, 'de'])
    expect(Object.keys(all.partialIndex!.partialFilterExpression ?? {})).toEqual(['b'])
  })

  it('refuses wrong directions, no keys, both kinds of keys and an invalid collation with 400 / 4006', async () => {
    for (const body of [{ keys: { z: 5 } }, { orderedKeys: [{ field: 'z', direction: 'banana' }] }, { keys: {} }, { keys: { a: 1 }, orderedKeys: [{ field: 'b', direction: '1' }] },
      { orderedKeys: [{ field: 'a', direction: '1' }, { field: 'a', direction: '-1' }] }, { orderedKeys: [{ field: 'a', direction: '1' }], indexOptionsRequest: { name: 'badCollation', collation: { strength: 2 } } }]) {
      const response = await create(body)
      expect(response.status, JSON.stringify(body)).toBe(400)
      expect(response.headers.get('x-error-code'), JSON.stringify(body)).toBe('4006')
    }
    const names = Object.keys(await details(collection))
    expect(names.some(name => name.startsWith('z_5'))).toBe(false)
    expect(names).not.toContain('badCollation')
  })

  it('keeps the request of the older versions working and needs the administrate grant', async () => {
    expect((await apis({ accessToken: adminToken }).indexApi.createIndex({ collectionName: collection, indexCreateRequest: { keys: { t2: -1 } } })).name).toBe('t2_-1')
    expect([401, 403]).toContain((await create({ orderedKeys: [{ field: 'a', direction: '1' }] }, userToken, 'accounts')).status)
  })
})

describe.runIf(isInProcess())('index details of indexes created in the database (IndexDetailsSuite)', () => {
  const collection = `indexDetails_${suffix}`

  beforeAll(async () => {
    await withDatabase(async (db) => {
      const target = db.collection(collection)
      await target.insertOne({ a: 1, b: 2, c: 3, title: 't', body: 'b' })
      await target.createIndex({ c: 1, b: -1 }, { name: 'compound' })
      await target.createIndex({ c: 1, a: 1, z: 1, y: 1, x: 1, w: -1 }, { name: 'six' })
      await target.createIndex({ a: 1 }, { name: 'partial', unique: true, partialFilterExpression: { b: { $gt: 1 } } })
      await target.createIndex({ b: 1 }, { name: 'sparseIndex', sparse: true })
      await target.createIndex({ title: 'text', body: 'text' }, { name: 'texts', default_language: 'german' })
    })
  })

  it('lists the keys in the order of the index, the options and the text fields', async () => {
    const all = await details(collection)
    expect(all.compound!.keys.map(key => [key.field, key.direction])).toEqual([['c', '1'], ['b', '-1']])
    expect(all.six!.keys.map(key => key.field)).toEqual(['c', 'a', 'z', 'y', 'x', 'w'])
    expect(all._id_!.keys).toEqual([{ field: '_id', direction: '1' }])
    expect([all.partial!.unique, all.partial!.sparse]).toEqual([true, false])
    expect(Object.keys(all.partial!.partialFilterExpression ?? {})).toEqual(['b'])
    expect([all.sparseIndex!.sparse, all.sparseIndex!.unique]).toEqual([true, false])
    expect(all.compound!.partialFilterExpression).toBeNull()
    expect(new Set(all.texts!.keys.map(key => `${key.field}:${key.direction}`))).toEqual(new Set(['title:text', 'body:text']))
    expect(new Set(Object.keys(all.texts!.weights ?? {}))).toEqual(new Set(['title', 'body']))
    expect(all.texts!.defaultLanguage).toBe('german')
  })

  it('needs the administrate grant', async () => {
    expect([401, 403]).toContain((await call(userToken, 'GET', indexPath('accounts', '/details'))).status)
    expect((await call(userToken, 'GET', indexPath('test', '/details'))).status).toBe(200)
  })
})

describe('index usage (IndexStatsSuite)', () => {
  const collection = `indexStats_${suffix}`

  beforeAll(async () => {
    await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), Array.from({ length: 20 }, (_, index) => ({ a: index + 1, b: `v${index + 1}` })))
    await call(adminToken, 'PUT', indexPath(collection), { keys: { a: 1 } })
    await call(adminToken, 'GET', documentsPath(collection, '?filter=a:5&rowsPerPage=10'))
  })

  it('gives the usage of the indexes without the address of the server', async () => {
    const usage = (await call(adminToken, 'GET', indexPath(collection, '/stats'))).body as Array<{ name: string, key: Record<string, unknown>, ops: number, since: string }>
    expect(new Set(usage.map(entry => entry.name))).toEqual(new Set(['_id_', 'a_1']))
    expect(usage.find(entry => entry.name === 'a_1')?.key).toEqual({ a: 1 })
    expect(usage.every(entry => entry.ops >= 0 && typeof entry.since === 'string')).toBe(true)
    expect(JSON.stringify(usage)).not.toContain('"host"')
    expect([401, 403]).toContain((await call(userToken, 'GET', indexPath(collection, '/stats'))).status)
  })
})
