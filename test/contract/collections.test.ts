import { randomBytes } from 'node:crypto'
import { Long } from 'mongodb'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from './setup/http'
import { apis, bearer, geodata, isInProcess, loginToken, request, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/CollectionSuite.scala`, `tests/CollectionInfoSuite.scala` and `tests/FieldDetailsSuite.scala`
// (aggregate and distinct follow with the documents)

let adminToken: string
let userToken: string
const admin = () => apis({ accessToken: adminToken }).collectionApi
const user = () => apis({ accessToken: userToken }).collectionApi

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

describe('collections', () => {
  it('lists all collections for an admin and the readable ones for a user', async () => {
    const all = await admin().listCollections()
    expect(all).toEqual(expect.arrayContaining(['accounts', 'admin-test', 'mc_roles', 'mc_token_cache', 'mc_users', 'pokemon', 'test', 'users']))
    expect(all).toEqual([...all].sort())
    const userCollections = await user().listCollections()
    // other test files create collections with a grant of the user (deleteTest) at the same time
    expect(userCollections).toEqual(expect.arrayContaining(['accounts', 'test', 'users']))
    expect(userCollections.every(name => ['accounts', 'test', 'users', 'deleteTest'].includes(name))).toBe(true)
  })

  it('gives the status of a collection', async () => {
    for (const api of [admin(), user()]) {
      const status = await api.getCollectionInformation({ collectionName: 'accounts' })
      expect(status.count).toBe(100)
      expect(status.size).toBeGreaterThan(0)
      expect(status.ns).toBe(`${target().database ?? 'test'}.accounts`)
      expect(status.map).toEqual({})
    }
    const detailed = await admin().getCollectionInformation({ collectionName: 'accounts', includeDetails: true })
    expect(Object.keys(detailed.map ?? {}).length).toBeGreaterThan(0)
    expect(JSON.stringify(detailed.map)).not.toContain('"host"')
    expect(detailed.map).not.toHaveProperty('ns')
  })

  it('refuses the status of a collection without grant', async () => {
    const response = await request('/mongodb/collections/companies', { headers: bearer(userToken) })
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-message')).toBe('user not authorized for collection')
  })

  it.runIf(isInProcess())('deletes a collection with the administrate grant only', async () => {
    await withDatabase(db => db.collection('deleteTest').createIndex({ index_for_test: 1 }))
    expect((await user().getCollectionInformation({ collectionName: 'deleteTest' })).ns).toBe(`${target().database}.deleteTest`)
    const denied = await request('/mongodb/collections/deleteTest', { method: 'DELETE', headers: bearer(userToken) })
    expect(denied.status).toBe(403)
    expect(denied.headers.get('x-error-message')).toBe('user not authorized for collection')
    expect((await admin().deleteCollection({ collectionName: 'deleteTest' })).value).toBe(true)
  })

  it('answers a collection that does not exist with 404 (2.0.0, 1.x answered true, empty lists or zeros)', async () => {
    const missing = 'collectionThatDoesNotExist'
    for (const [method, path] of [['DELETE', ''], ['DELETE', '/clear'], ['GET', ''], ['GET', '/fields'], ['GET', '/fields/detail'], ['GET', '/schema'], ['GET', '/schema/analysis'], ['GET', '/index/stats']] as const) {
      const response = await call(adminToken, method, `/mongodb/collections/${missing}${path}`)
      expect([response.status, response.body?.msg], `${method} ${path}`).toEqual([404, `the collection ${missing} does not exist`])
    }
  })

  it.runIf(isInProcess())('clears a collection of another database', async () => {
    const other = `${target().database}_other`
    await withDatabase(db => db.client.db(other).collection('collectionName').insertOne({ key: 'value' }))
    expect((await admin().clearCollection({ collectionName: `${other}:collectionName` })).value).toBe(true)
    expect(await withDatabase(db => db.client.db(other).collection('collectionName').countDocuments())).toBe(0)
    expect((await apis({ accessToken: adminToken }).databaseApi.deleteDatabase({ databaseName: other })).value).toBe(true)
  })

  it('lists the fields of a collection', async () => {
    expect((await admin().getCollectionFields({ collectionName: geodata('locations') })).sort()).toEqual(['_id', 'checkedAt', 'geodata', 'name', 'type'])
  })
})

describe('schema sampling and JSON schema types (2.0.0)', () => {
  const collection = `schemaSample_${randomBytes(3).toString('hex')}`
  const get = (path: string) => call(adminToken, 'GET', `/mongodb/collections/${collection}${path}`)

  beforeAll(async () => {
    await call(adminToken, 'PUT', `/mongodb/collections/${collection}/documents/many/insert`, Array.from({ length: 1500 }, (_, index) => ({ n: index, ...(index === 1499 ? { rare: true } : {}) })))
  })

  it('analyses a sample of 1000 documents by default, every document with sampleSize=0', async () => {
    const sampled = (await get('/schema/analysis')).body
    expect([sampled.count, sampled.sample]).toEqual([1500, 1000])
    const all = (await get('/schema/analysis?sampleSize=0')).body
    expect([all.count, all.sample, all.percentageOfAnalysed]).toEqual([1500, 1500, 1])
    expect(all.fields.map((field: { name: string }) => field.name)).toContain('rare')
    expect((await get('/fields?sampleSize=0')).body).toContain('rare')
    expect((await get('/fields/detail?sampleSize=0')).body.map((field: { path: string }) => field.path)).toContain('rare')
    expect((await get('/schema/analysis?sampleSize=-1')).status).toBe(400)
  })

  it('writes the id as string with the pattern of an ObjectId', async () => {
    const schema = (await get('/schema?sampleSize=0')).body
    const definition = Object.values(schema.definitions as Record<string, { properties: Record<string, unknown> }>)[0]!
    expect(definition.properties._id).toEqual({ type: 'string', pattern: '^[0-9a-fA-F]{24}$' })
    expect(definition.properties.rare).toEqual({ type: 'boolean' })
  })
})

describe('schema of a collection', () => {
  it('analyses the users', async () => {
    const analysis = await admin().getSchemaAnalysis({ collectionName: 'users' })
    expect(analysis.count).toBe(1000)
    expect(analysis.sample).toBe(1000)
    expect(analysis.percentageOfAnalysed).toBe(1)
    const email = analysis.fields?.find(field => field.name.toLowerCase() === 'email')
    expect(email?.percentageOfParent).toBe(1)
  })

  it('contains only the fields of the requested collection, also when repeated', async () => {
    const fieldNames = async (collection: string) => new Set((await admin().getSchemaAnalysis({ collectionName: collection })).fields?.map(field => field.name))
    const columns = async (collection: string) => new Set(await admin().getCollectionFields({ collectionName: collection }))
    const usersFirst = await fieldNames('users')
    const pokemon = await fieldNames('pokemon')
    expect(usersFirst).toEqual(await columns('users'))
    expect(pokemon).toEqual(await columns('pokemon'))
    expect(await fieldNames('users')).toEqual(usersFirst)
    expect(pokemon.has('email')).toBe(false)
  })

  it('gives a JSON schema with the definitions of the requested collection only', async () => {
    const users = await admin().getJsonSchema({ collectionName: 'users' })
    const pokemon = await admin().getJsonSchema({ collectionName: 'pokemon' })
    expect(users.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
    expect(users.$ref).toBe('#/definitions/Users')
    expect(Object.keys(pokemon.definitions ?? {})).not.toContain('Users')
    expect(Object.keys(users.definitions ?? {})).not.toContain('Pokemon')
    expect(users.definitions?.Users?.properties?.email).toEqual({ type: 'string' })
    expect(users.definitions?.Users?.required).toContain('email')
  })
})

describe('information of all collections (CollectionInfoSuite)', () => {
  const info = (token: string, query = '') => request(`/mongodb/collections/info${query}`, { headers: bearer(token) })
  const names = async (token: string, query = '') => ((await (await info(token, query)).json()) as Array<{ name: string }>).map(entry => entry.name)

  it('gives an admin every collection with the numbers of the single request', async () => {
    const all = await apis({ accessToken: adminToken }).collectionApi.listCollectionInformation()
    const accounts = all.find(entry => entry.name === 'accounts')!
    const single = await admin().getCollectionInformation({ collectionName: 'accounts' })
    expect(accounts.count).toBe(single.count)
    expect(accounts.nindexes).toBe(single.nindexes)
    expect(accounts.available).toBe(true)
    // other test files create collections at the same time, so the seeded ones are compared
    expect(all.map(entry => entry.name)).toEqual(expect.arrayContaining(['accounts', 'admin-test', 'mc_users', 'pokemon', 'test', 'users']))
  })

  it('gives a user the collections with a read grant only', async () => {
    const userNames = await names(userToken)
    expect(userNames).toEqual(expect.arrayContaining(['accounts', 'test', 'users']))
    expect(userNames.every(name => ['accounts', 'test', 'users', 'deleteTest'].includes(name))).toBe(true)
  })

  it('restricts the answer to the names', async () => {
    expect(new Set(await names(adminToken, '?name=accounts&name=test'))).toEqual(new Set(['accounts', 'test']))
    expect(await names(userToken, '?name=accounts&name=pokemon')).toEqual(['accounts'])
    expect(await names(adminToken, '?name=does-not-exist')).toEqual([])
  })

  it('gives the collections of another database with their full names', async () => {
    const database = target().geodataDatabase
    // other files create a bucket in this database for a moment (cursor-paging): its .files / .chunks are not part of this list
    const isBucket = (name: string) => /\.(?:files|chunks)$/.test(name)
    expect(new Set((await names(adminToken, `?database=${database}`)).filter(name => !isBucket(name)))).toEqual(new Set([geodata('companies'), geodata('locations')]))
    expect(await names(userToken, `?database=${database}`)).toEqual([geodata('locations')])
    expect(await names(adminToken, `?database=${database}&name=locations`)).toEqual([geodata('locations')])
    expect(await names(adminToken, `?database=${database}&name=${geodata('locations')}`)).toEqual([geodata('locations')])
    expect(await names(adminToken, `?database=${database}&name=otherdb:locations`)).toEqual([])
  })

  it('treats the default database by name like no database', async () => {
    // with names: other test files create collections at the same time
    const query = '&name=accounts&name=pokemon&name=users'
    expect(await names(adminToken, `?database=${target().database ?? 'test'}${query}`)).toEqual(await names(adminToken, `?${query.slice(1)}`))
    expect(await names(adminToken, `?${query.slice(1)}`)).toEqual(['accounts', 'pokemon', 'users'])
  })

  it('answers a database that does not exist with 404 for an admin and an empty list for a user', async () => {
    const response = await info(adminToken, '?database=no-such-database')
    expect(response.status).toBe(404)
    expect(response.headers.get('x-error-message')).toBe('database not found')
    expect(await names(userToken, '?database=no-such-database')).toEqual([])
  })

  it.runIf(isInProcess())('lists a collection without statistics (a view) as not available', async () => {
    await withDatabase(db => db.createCollection('accountsView', { viewOn: 'accounts', pipeline: [{ $limit: 1 }] }))
    try {
      const all = await apis({ accessToken: adminToken }).collectionApi.listCollectionInformation()
      expect(all.find(entry => entry.name === 'accountsView')?.available).toBe(false)
      expect(all.find(entry => entry.name === 'accounts')?.available).toBe(true)
    }
    finally {
      await withDatabase(db => db.collection('accountsView').drop())
    }
  })
})

describe.runIf(isInProcess())('field details (FieldDetailsSuite)', () => {
  const collection = `fieldDetails_${randomBytes(3).toString('hex')}`
  const byPath = async (query = '') => {
    const response = await request(`/mongodb/collections/${collection}/fields/detail${query}`, { headers: bearer(adminToken) })
    expect(response.status).toBe(200)
    const fields = await response.json() as Array<{ path: string, types: Array<{ type: string, count: number }> }>
    return Object.fromEntries(fields.map(field => [field.path, Object.fromEntries(field.types.map(type => [type.type, type.count]))]))
  }

  beforeAll(async () => {
    // whole numbers of a request body are Int64, like documents inserted through the API
    await withDatabase(db => db.collection(collection).insertMany(Array.from({ length: 20 }, (_, index) => {
      const i = index + 1
      return { name: `doc${i}`, age: i <= 15 ? Long.fromNumber(i) : `${i}`, address: { city: 'c', zip: Long.fromNumber(i) }, tags: ['a', 'b'] }
    })))
  })

  it('has one entry per path, the elements of an array are path[]', async () => {
    expect(new Set(Object.keys(await byPath()))).toEqual(new Set(['_id', 'name', 'age', 'address', 'address.city', 'address.zip', 'tags', 'tags[]']))
  })

  it('counts the types of the values of a path', async () => {
    const fields = await byPath()
    expect(fields.name).toEqual({ string: 20 })
    expect(fields.age).toEqual({ long: 15, string: 5 })
    expect(fields.address).toEqual({ object: 20 })
    expect(fields['address.zip']).toEqual({ long: 20 })
    expect(fields.tags).toEqual({ array: 20 })
    expect(fields['tags[]']).toEqual({ string: 40 })
  })

  it('limits the nested paths by the depth and the documents by the sample', async () => {
    const flat = Object.keys(await byPath('?depth=0'))
    expect(flat).toContain('address')
    expect(flat.some(path => path.startsWith('address.'))).toBe(false)
    expect((await byPath('?sampleSize=5')).name).toEqual({ string: 5 })
  })

  it('limits the nested fields of the schema analysis and the JSON schema by depth (spec v2, was deepth)', async () => {
    const address = async (depth?: number) => (await admin().getSchemaAnalysis({ collectionName: collection, depth })).fields?.find(field => field.name === 'address')
    expect((await address())?.subFields?.length).toBeGreaterThan(0)
    expect((await address(0))?.subFields ?? []).toEqual([])
    const propertyCount = async (depth?: number) => Object.values((await admin().getJsonSchema({ collectionName: collection, depth })).definitions ?? {})
      .reduce((sum, definition) => sum + Object.keys(definition.properties ?? {}).length, 0)
    expect(await propertyCount(0)).toBeLessThan(await propertyCount())
  })

  it('does not round the share of the analysed documents down to 0 for a sample', async () => {
    const sample = await admin().getSchemaAnalysis({ collectionName: collection, sampleSize: 5 })
    expect([sample.count, sample.sample, sample.percentageOfAnalysed]).toEqual([20, 5, 0.25])
    expect((await admin().getSchemaAnalysis({ collectionName: collection })).percentageOfAnalysed).toBe(1)
  })

  it('needs the read grant', async () => {
    expect([401, 403]).toContain((await request('/mongodb/collections/other/fields/detail', { headers: bearer(userToken) })).status)
    expect((await request('/mongodb/collections/accounts/fields/detail', { headers: bearer(userToken) })).status).toBe(200)
  })
})
