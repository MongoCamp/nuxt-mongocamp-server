import { beforeAll, describe, expect, it } from 'vitest'
import { apis, bearer, isInProcess, loginToken, request, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/DatabaseSuite.scala` and the database part of `tests/OtherDatabaseSuite.scala`
// (exact lists of the Scala server depend on its other collections, the checks here are on the seeded ones)

let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

describe('databases as admin', () => {
  it('lists the databases, sorted', async () => {
    const names = await apis({ accessToken: adminToken }).databaseApi.listDatabases()
    expect(names).toContain(target().geodataDatabase)
    expect(names).toEqual([...names].sort())
  })

  it('gives the infos of the databases', async () => {
    const infos = await apis({ accessToken: adminToken }).databaseApi.databaseInfos()
    const geodata = infos.find(info => info.name === target().geodataDatabase)
    expect(geodata?.empty).toBe(false)
    expect(geodata!.sizeOnDisk).toBeGreaterThan(0)
  })

  it.runIf(isInProcess())('gives the info of a database and deletes it, then it is not found', async () => {
    const name = `${target().database}_delete`
    await withDatabase(async (db) => {
      await db.client.db(name).collection('collection').createIndex({ index_for_test: 1 })
    })
    const info = await apis({ accessToken: adminToken }).databaseApi.getDatabaseInfo({ databaseName: name })
    expect(info.name).toBe(name)
    expect((await apis({ accessToken: adminToken }).databaseApi.deleteDatabase({ databaseName: name })).value).toBe(true)
    const response = await request(`/mongodb/databases/${name}`, { headers: bearer(adminToken) })
    expect(response.status).toBe(404)
    expect(response.headers.get('x-error-message')).toBe('database not found')
  })

  it('lists the collections of a database', async () => {
    const geodata = await apis({ accessToken: adminToken }).databaseApi.listCollectionsByDatabase({ databaseName: target().geodataDatabase })
    // the bucket test of another file creates a bucket in this database for a moment
    expect(geodata.filter(name => !name.endsWith('.files') && !name.endsWith('.chunks'))).toEqual(['companies', 'locations'])
    const defaultDatabase = await apis({ accessToken: adminToken }).databaseApi.listCollectionsByDatabase({ databaseName: target().database ?? 'test' })
    expect(defaultDatabase).toEqual(expect.arrayContaining(['accounts', 'admin-test', 'mc_roles', 'mc_users', 'pokemon', 'test', 'users']))
  })
})

describe('databases as user', () => {
  it.each([
    ['GET', '/mongodb/databases'],
    ['GET', '/mongodb/databases/infos'],
    ['DELETE', '/mongodb/databases/test-db'],
  ])('%s %s needs an admin', async (method, path) => {
    const response = await request(path, { method, headers: bearer(userToken) })
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-message')).toBe('user not authorized for request')
  })

  it('lists only the collections the user may read', async () => {
    const defaultDatabase = await apis({ accessToken: userToken }).databaseApi.listCollectionsByDatabase({ databaseName: target().database ?? 'test' })
    // other test files create collections with a grant of the user (deleteTest) at the same time
    expect(defaultDatabase).toEqual(expect.arrayContaining(['accounts', 'test', 'users']))
    expect(defaultDatabase.every(name => ['accounts', 'test', 'users', 'deleteTest'].includes(name))).toBe(true)
    const geodata = await apis({ accessToken: userToken }).databaseApi.listCollectionsByDatabase({ databaseName: target().geodataDatabase })
    expect(geodata).toEqual(['locations'])
  })
})

describe('databases that do not exist (2.0.0)', () => {
  const missing = 'mongocamp_contract_missing_db'
  const send = (method: string, path: string, token: string) => request(path, { method, headers: bearer(token) })

  it('answers 404 to an administrator for read, collections and drop (1.x: collections [] and drop true)', async () => {
    for (const [method, path] of [['GET', `/mongodb/databases/${missing}`], ['GET', `/mongodb/databases/${missing}/collections`], ['DELETE', `/mongodb/databases/${missing}`]] as const) {
      const response = await send(method, path, adminToken)
      expect(response.status, `${method} ${path}`).toBe(404)
    }
  })

  it('answers an empty list to every other user, who cannot find out which databases exist', async () => {
    const response = await send('GET', `/mongodb/databases/${missing}/collections`, userToken)
    expect([response.status, await response.json()]).toEqual([200, []])
  })
})
