import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { configDefinitions } from '@sfxcode/mongocamp-server-core'
import { call } from './setup/http'
import { adminCredentials, seedUsersAndRoles } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { apis, bearer, isInProcess, loginToken, request, startExtraServer, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/ApplicationSuite.scala`, `SystemInfoSuite.scala`, `SystemStatsSuite.scala` and
// `SystemCapabilitiesSuite.scala`, plus cluster and shutdown

let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

const admin = () => apis({ accessToken: adminToken })

describe('system info (SystemInfoSuite)', () => {
  it('has the version of the database for an admin', async () => {
    const info = await admin().systemApi.systemInfo()
    expect(info.mongoDbVersionArray!.length).toBeGreaterThanOrEqual(3)
    expect(info.mongoDbVersionArray![0]).toBeGreaterThanOrEqual(6)
    expect(info.mongoDbVersion.startsWith(info.mongoDbVersionArray!.slice(0, 3).join('.'))).toBe(true)
  })

  it('is not given to a user or without credentials', async () => {
    const response = await call(userToken, 'GET', '/system/info')
    expect([response.status, response.headers.get('x-error-message')]).toEqual([403, 'user not authorized for request'])
    expect((await request('/system/info')).status).toBe(401)
  })
})

describe('system stats (SystemStatsSuite)', () => {
  it('has uptime, connections and counters that grow', async () => {
    const first = await admin().systemApi.systemStats()
    expect(first.partial).toBe(false)
    expect(first.uptimeSeconds).toBeGreaterThan(0)
    expect(first.connections!.current).toBeGreaterThanOrEqual(1)
    expect(first.opcounters!.command).toBeGreaterThan(0)
    const second = await admin().systemApi.systemStats()
    expect(second.opcounters!.command).toBeGreaterThanOrEqual(first.opcounters!.command)
    expect(second.opcounters!.insert).toBeGreaterThanOrEqual(first.opcounters!.insert)
  })

  it('does not tell where the database is', async () => {
    const response = await call(adminToken, 'GET', '/system/stats')
    const body = JSON.stringify(response.body)
    expect(response.status).toBe(200)
    expect(body.toLowerCase()).not.toContain('host')
    expect(body).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/)
  })

  it('is not given to a user or without credentials', async () => {
    expect((await call(userToken, 'GET', '/system/stats')).headers.get('x-error-message')).toBe('user not authorized for request')
    expect((await request('/system/stats')).status).toBe(401)
  })
})

describe('capabilities (SystemCapabilitiesSuite)', () => {
  it('are given to an admin and a user', async () => {
    for (const token of [adminToken, userToken]) {
      const result = await apis({ accessToken: token }).systemApi.systemCapabilities()
      expect(result.serverVersion).toBe((await admin().systemApi.version()).version)
      expect(result.mongoDbMajor).toBeGreaterThanOrEqual(6)
      expect(result.features).toEqual(expect.arrayContaining(['export', 'import', 'collectionCopy', 'collectionRename', 'systemInfo', 'capabilities']))
      expect(result.limits).toEqual({ importMaxBytes: 1_073_741_824, bodyMaxBytes: 67_108_864, pagingMaxRows: 0, exportMaxDocuments: 0, gridfsUploadMaxBytes: 0, grantDeniedStatus: 403, rateLimitLogin: '10/15m', rateLimitRequests: '' })
      expect(result.aggregationStagesDenied).toEqual(expect.arrayContaining(['$function', '$out']))
    }
  })

  it('are not given without credentials', async () => {
    expect((await request('/system/capabilities')).status).toBe(401)
  })
})

describe('cluster', () => {
  it('has this process as only member and coordinator, for admins', async () => {
    const cluster = await admin().systemApi.viewCluster()
    expect(cluster.members).toHaveLength(1)
    expect(cluster.coordinator).toEqual(cluster.members![0])
    expect(cluster.coordinator.coordinator).toBe(true)
    expect((await call(userToken, 'GET', '/system/cluster')).status).toBe(403)
  })
})

describe('configurations in the database of the main server', () => {
  it('lists every configuration (60 in 2.10: 44 of the server, 16 of logging and metrics; more since 2.11) and the settings, hides the secrets, for admins only', async () => {
    const list = await admin().applicationApi.listConfigurations()
    expect(list).toHaveLength(configDefinitions.length)
    const server = list.find(entry => entry.key === 'SERVER_INTERFACE')!
    expect([server.configType, server.value, server.needsRestartForActivation]).toEqual(['String', '0.0.0.0', true])
    expect(list.find(entry => entry.key === 'AUTH_SECRET')!.value).toBe('********')
    const settings = await admin().applicationApi.settings()
    expect(Object.keys(settings.configurations)).toHaveLength(configDefinitions.length)
    expect(settings.configurations.CORS_HEADERS_ALLOWED).toEqual(['Authorization', 'Content-Type', 'X-Requested-With', 'X-AUTH-APIKEY'])
    expect(settings.configurations.AUTH_EXPIRING_DURATION).toBe('6 hours')
    // 2.1.0: the plugin fields of the Scala server are gone, so are its plugin settings
    expect(Object.keys(settings)).toEqual(['configurations'])
    expect(Object.keys(settings.configurations).some(key => key.startsWith('PLUGINS_') || key === 'HTTP_CLIENT_HEADERS')).toBe(false)
    for (const path of ['/system/settings', '/system/configurations', '/system/configurations/SERVER_INTERFACE']) {
      expect((await call(userToken, 'GET', path)).status, path).toBe(403)
    }
    expect((await call(userToken, 'PATCH', '/system/configurations/SERVER_INTERFACE', { value: 'x' })).status).toBe(403)
  })

  it('answers an unknown key with 404 (2.0.0, 1.x answered 200 null)', async () => {
    const response = await call(adminToken, 'GET', '/system/configurations/UNKNOWN_KEY')
    expect([response.status, response.body.msg]).toEqual([404, 'configuration not found'])
  })
})

// the stored configurations are changed here: a database of its own, so that the servers of the other files do not see them
describe.runIf(isInProcess())('changed configurations (ApplicationSuite, SystemCapabilitiesSuite)', () => {
  const database = `${target().database}_config_${randomBytes(3).toString('hex')}`
  let server: ExtraServer
  let token: string
  let userTokenOfServer: string

  beforeAll(async () => {
    await withDatabase(async (db) => {
      await seedUsersAndRoles(db.client.db(database), target().geodataDatabase)
    })
    server = await startExtraServer({ CONNECTION_DATABASE: database })
    token = await loginToken(adminCredentials, server.baseUrl)
    userTokenOfServer = await loginToken(target().testUser, server.baseUrl)
  })

  afterAll(async () => {
    await server?.close()
    await withDatabase(db => db.client.db(database).dropDatabase())
  })

  const client = () => apis({ accessToken: token }, server.baseUrl)

  it('edits a configuration for a key', async () => {
    expect((await client().applicationApi.updateConfiguration({ configurationKey: 'SERVER_INTERFACE', jsonValueAny: { value: 'localhost' } })).value).toBe(true)
    expect(await client().applicationApi.getConfig({ configurationKey: 'SERVER_INTERFACE' })).toMatchObject({ key: 'SERVER_INTERFACE', configType: 'String', value: 'localhost', needsRestartForActivation: true })
  })

  it('resets a configuration to its default (2.6.0)', async () => {
    const api = client().applicationApi
    expect((await api.updateConfiguration({ configurationKey: 'BODY_MAX_BYTES', jsonValueAny: { value: 2000 } })).value).toBe(true)
    expect((await client().systemApi.systemCapabilities()).limits.bodyMaxBytes).toBe(2000)
    expect((await api.resetConfiguration({ configurationKey: 'BODY_MAX_BYTES' })).value).toBe(true)
    expect((await client().systemApi.systemCapabilities()).limits.bodyMaxBytes).toBe(67_108_864)
    expect(await api.getConfig({ configurationKey: 'BODY_MAX_BYTES' })).toMatchObject({ value: 67_108_864, comment: '' })
    const reset = (key: string) => request(`/system/configurations/${key}`, { method: 'DELETE', headers: bearer(token) }, server.baseUrl)
    expect((await reset('UNKNOWN_KEY')).status).toBe(404)
    expect((await reset('CONNECTION_DATABASE')).status).toBe(400)
    expect((await reset('AUTH_SECRET')).status).toBe(400)
    expect((await request('/system/configurations/BODY_MAX_BYTES', { method: 'DELETE', headers: bearer(userTokenOfServer) }, server.baseUrl)).status).toBe(403)
  })

  it('tells where a value comes from and whether it is the default (2.8.0)', async () => {
    const raw = async (key: string) => JSON.parse(await (await request(`/system/configurations/${key}`, { headers: bearer(token) }, server.baseUrl)).text())
    expect(await raw('BODY_MAX_BYTES')).toMatchObject({ source: 'stored', defaultValue: 67_108_864, isDefault: true })
    // a value stored before 2.6.0 (no changedAt) that is no default of any version
    await withDatabase(db => db.client.db(database).collection('mc_configuration').updateOne({ key: 'BODY_MAX_BYTES' }, { $set: { value: 4096 } }))
    expect(await raw('BODY_MAX_BYTES')).toMatchObject({ value: 4096, source: 'stored', isDefault: false })
    expect((await client().applicationApi.updateConfiguration({ configurationKey: 'BODY_MAX_BYTES', jsonValueAny: { value: 2000 } })).value).toBe(true)
    expect(await raw('BODY_MAX_BYTES')).toMatchObject({ value: 2000, source: 'patched', isDefault: false })
    expect((await client().applicationApi.resetConfiguration({ configurationKey: 'BODY_MAX_BYTES' })).value).toBe(true)
    expect(await raw('BODY_MAX_BYTES')).toMatchObject({ value: 67_108_864, source: 'stored', isDefault: true })
    const secret = await raw('AUTH_SECRET')
    expect([secret.value, secret.source, 'defaultValue' in secret]).toEqual(['********', 'stored', false])
    const list = await client().applicationApi.listConfigurations()
    expect(list.filter(entry => entry.isDefault === false && entry.source === 'stored')).toEqual([])
  })

  it('answers 403 for a missing grant on a database that stored the old default 401 (2.6.0)', async () => {
    const legacy = `${database}_legacy`
    await withDatabase(async (db) => {
      await seedUsersAndRoles(db.client.db(legacy), target().geodataDatabase)
      await db.client.db(legacy).collection('mc_configuration').insertOne({ key: 'AUTH_GRANT_DENIED_STATUS', value: 401, configType: 'Long', comment: '', needsRestartForActivation: false })
    })
    const old = await startExtraServer({ CONNECTION_DATABASE: legacy })
    try {
      const userToken = await loginToken(target().testUser, old.baseUrl)
      expect((await request('/admin/users', { headers: bearer(userToken) }, old.baseUrl)).status).toBe(403)
    }
    finally {
      await old.close()
      await withDatabase(db => db.client.db(legacy).dropDatabase())
    }
  })

  it('puts a changed configuration into the capabilities at once and back', async () => {
    const update = (configurationKey: string, value: unknown) => client().applicationApi.updateConfiguration({ configurationKey, jsonValueAny: { value } })
    expect((await update('AUTH_GRANT_DENIED_STATUS', 403)).value).toBe(true)
    expect((await update('IMPORT_MAX_BYTES', 2000)).value).toBe(true)
    expect((await update('AGGREGATION_STAGES_DENIED', ['$limit', '$skip'])).value).toBe(true)
    const result = await apis({ accessToken: userTokenOfServer }, server.baseUrl).systemApi.systemCapabilities()
    expect(result.limits).toMatchObject({ importMaxBytes: 2000, grantDeniedStatus: 403 })
    expect(result.aggregationStagesDenied).toEqual(['$limit', '$skip'])
    // the status is active for the routes too
    expect((await request('/system/info', { headers: { authorization: `Bearer ${userTokenOfServer}` } }, server.baseUrl)).status).toBe(403)
    expect((await update('AUTH_GRANT_DENIED_STATUS', '401')).value).toBe(true)
    expect((await update('IMPORT_MAX_BYTES', 1_073_741_824)).value).toBe(true)
    expect((await update('AGGREGATION_STAGES_DENIED', ['$function', '$out'])).value).toBe(true)
    expect((await apis({ accessToken: userTokenOfServer }, server.baseUrl).systemApi.systemCapabilities()).limits.grantDeniedStatus).toBe(401)
  })

  it('refuses a value of the wrong type with 400 and answers false for an unknown or non persistent key', async () => {
    const send = async (method: string, key: string, body?: unknown) => {
      const response = await request(`/system/configurations/${key}`, { method, headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, server.baseUrl)
      return { status: response.status, body: await response.json().catch(() => undefined) }
    }
    const patch = (key: string, body: unknown) => send('PATCH', key, body)
    for (const [key, value] of [['IMPORT_MAX_BYTES', 'many'], ['AUTH_CACHE_DB', 5], ['AUTH_EXPIRING_DURATION', 'soon'], ['CORS_ORIGINS_ALLOWED', 5]] as const) {
      expect((await patch(key, { value })).status, `${key}`).toBe(400)
    }
    expect((await patch('IMPORT_MAX_BYTES', {})).status).toBe(400)
    // 2.0.0: the reasons as status (1.x answered false for both)
    expect((await patch('UNKNOWN_KEY', { value: 1 })).status).toBe(404)
    const readOnly = await patch('CONNECTION_DATABASE', { value: 'x' })
    expect([readOnly.status, readOnly.body.msg]).toEqual([400, 'CONNECTION_DATABASE cannot be changed at runtime, it is read at the start only'])
    expect((await patch('AUTH_EXPIRING_DURATION', { value: '2h' })).body).toEqual({ value: true })
    expect((await send('GET', 'AUTH_EXPIRING_DURATION')).body.value).toBe('2 hours')
  })
})

describe.runIf(isInProcess())('shutdown', () => {
  it('stops a standalone server after the answer, for admins only', async () => {
    const calls: boolean[] = []
    const server = await startExtraServer({}, { shutdown: (force) => {
      calls.push(force)
    } })
    try {
      const token = await loginToken(adminCredentials, server.baseUrl)
      const user = await loginToken(target().testUser, server.baseUrl)
      expect((await request('/system?force=true', { method: 'DELETE', headers: { authorization: `Bearer ${user}` } }, server.baseUrl)).status).toBe(403)
      expect((await apis({ accessToken: token }, server.baseUrl).applicationApi.shutdown({ force: true })).value).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(calls).toEqual([true])
    }
    finally {
      await server.close()
    }
  })

  it('refuses the shutdown of an embedded server with 400', async () => {
    const response = await call(adminToken, 'DELETE', '/system')
    expect(response.status).toBe(400)
  })
})
