import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { adminCredentials, seedUsersAndRoles } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, request, startExtraServer, target, withDatabase } from './setup/target'

// ported from mongocamp-plugin-requestlogging `TestLoggingSuite.scala` and mongocamp-plugin-micrometer `MetricsSuite.scala` /
// `PersistenceSuite.scala`; the plugins are part of the core and switched on by configuration

const sleep = (millis: number) => new Promise(resolve => setTimeout(resolve, millis))

describe.runIf(isInProcess())('request logging and metrics', () => {
  const database = `${target().database}_metrics_${randomBytes(3).toString('hex')}`
  let server: ExtraServer
  let token: string
  const db = <T>(body: (db: import('mongodb').Db) => Promise<T>) => withDatabase(async main => body(main.client.db(database)))
  const get = async (path: string) => (await request(path, { headers: bearer(token) }, server.baseUrl))

  beforeAll(async () => {
    await withDatabase(async main => seedUsersAndRoles(main.client.db(database), target().geodataDatabase))
    server = await startExtraServer({
      CONNECTION_DATABASE: database,
      REQUESTLOGGING_ENABLED: true,
      METRICS_ENABLED: true,
      METRICS_MONGODB_DATABASE: true,
      METRICS_MONGODB_COLLECTIONS: ['mc_users'],
      METRICS_MONGODB_CONNECTIONS: true,
      METRICS_MONGODB_NETWORK: true,
      METRICS_MONGODB_OPERATION: true,
      METRICS_MONGODB_SERVER: true,
      METRICS_MONGODB_COMMAND: true,
      METRICS_MONGODB_CONNECTIONPOOL: true,
      LOGGING_METRICS_MONGODB_STEP: '300ms',
      // the deprecated alias of LOGGING_METRICS_MONGODB_RUNTIME still switches the runtime snapshots on
      LOGGING_METRICS_MONGODB_JVM: true,
      LOGGING_METRICS_MONGODB_SYSTEM: true,
      LOGGING_METRICS_MONGODB_MONGO: true,
      LOGGING_METRICS_MONGODB_EVENT: true,
    })
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await server?.close()
    await withDatabase(main => main.client.db(database).dropDatabase())
  })

  it('logs a request as new and completes it with duration, code and the request id (TestLoggingSuite)', async () => {
    // a slow request: the first line of an import is sent at once, the end of the body when the test releases it
    let release: () => void = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":1}\n'))
      },
      async pull(controller) {
        await released
        controller.enqueue(new TextEncoder().encode('{"a":2}\n'))
        controller.close()
      },
    })
    const pending = fetch(`${server.baseUrl}${documentsPath('logged', '/import')}`, { method: 'POST', headers: bearer(token), body, duplex: 'half' } as RequestInit)
    const logs = () => db(main => main.collection('mc_request_logging').find({ methodName: 'importDocuments' }).toArray())
    let started = await logs()
    for (let attempt = 0; started.length === 0 && attempt < 40; attempt++) {
      await sleep(50)
      started = await logs()
    }
    expect(started).toHaveLength(1)
    expect([started[0]!.duration, started[0]!.responseCode, started[0]!.userId, started[0]!.controller, started[0]!.httpMethod]).toEqual([-1, -1, adminCredentials.user, 'Document', 'POST'])
    await sleep(300)
    release()
    const response = await pending
    expect(response.status).toBe(200)
    await sleep(100)
    const completed = await logs()
    expect(completed).toHaveLength(1)
    expect(completed[0]!.requestId).toBe(response.headers.get('x-request-id'))
    expect(completed[0]!.duration).toBeGreaterThanOrEqual(250)
    expect(completed[0]!.responseCode).toBe(200)
    expect(completed[0]!.applicationName).toBeTypeOf('string')
  })

  it('marks credentials that are not valid', async () => {
    await request('/mongodb/databases', { headers: bearer('not-a-token') }, server.baseUrl)
    await sleep(100)
    const entry = await db(main => main.collection('mc_request_logging').findOne({ methodName: 'ListDatabases', userId: 'INVALID_TOKEN' }))
    expect(entry?.responseCode).toBe(401)
  })

  it('gives the metrics of the four categories in the shape of the plugin (MetricsSuite)', async () => {
    await call(token, 'GET', '/version')
    const sizes: Record<string, number> = {}
    for (const category of ['runtime', 'system', 'mongodb', 'events']) {
      const response = await get(`/system/monitoring/${category}`)
      expect(response.status, category).toBe(200)
      const metrics = await response.json() as Array<{ name: string, metricsType: string, description: string, baseUnit: string, measurements: Array<{ statisticType: string, value: number }> }>
      sizes[category] = metrics.length
      expect(metrics.every(metric => typeof metric.name === 'string' && typeof metric.metricsType === 'string' && Array.isArray(metric.measurements)), category).toBe(true)
    }
    expect(sizes.runtime).toBeGreaterThan(15)
    expect(sizes.system).toBeGreaterThan(5)
    expect(sizes.mongodb).toBeGreaterThanOrEqual(20)
    expect(sizes.events).toBeGreaterThan(1)
    const mongo = await (await get('/system/monitoring/mongodb')).json() as Array<{ name: string, measurements: Array<{ value: number }>, tags: Record<string, string> }>
    expect(mongo.find(metric => metric.name === 'mongodb_server_status_operations_query')!.measurements[0]!.value).toBeGreaterThan(0)
    expect(mongo.find(metric => metric.name === 'mongodb_collection_avg_obj_size_bytes')!.tags).toEqual({ collection: 'mc_users' })
    expect(mongo.find(metric => metric.name === 'mongodb_driver_pool_size')!.measurements[0]!.value).toBeGreaterThanOrEqual(1)
    expect(mongo.some(metric => metric.name === 'mongodb_driver_commands_seconds')).toBe(true)
  })

  it('answers the deprecated /system/monitoring/jvm with the runtime metrics and the successor (2.1.0)', async () => {
    const response = await get('/system/monitoring/jvm')
    expect(response.status).toBe(200)
    expect(response.headers.get('deprecation')).toBe('true')
    expect(response.headers.get('link')).toBe('</system/monitoring/runtime>; rel="successor-version"')
    const names = (await response.json() as Array<{ name: string }>).map(metric => metric.name)
    expect(names.length).toBeGreaterThan(15)
    expect(names.every(name => name.startsWith('nodejs_'))).toBe(true)
  })

  it('gives the Prometheus text and the metrics only to admins', async () => {
    const response = await get('/system/monitoring/prometheus')
    expect(response.headers.get('content-type')).toContain('text/plain')
    const text = await response.text()
    expect(text).toContain('# TYPE event_http_request_completed_seconds histogram')
    expect(text).toContain('nodejs_heap_size_used_bytes')
    const user = await loginToken(target().testUser, server.baseUrl)
    expect((await request('/system/monitoring/runtime', { headers: bearer(user) }, server.baseUrl)).status).toBe(403)
    expect((await request('/system/monitoring/jvm', { headers: bearer(user) }, server.baseUrl)).status).toBe(403)
  })

  it('writes snapshots of the categories into the monitoring collections (PersistenceSuite)', async () => {
    await sleep(700)
    const latest = (collection: string) => db(main => main.collection(collection).find().sort({ date: -1 }).limit(1).next())
    const runtime = await latest('monitoring_runtime')
    expect(runtime?.nodejs_heap_size_used_bytes).toMatchObject({ metricType: 'gauge' })
    expect(runtime?.date).toBeInstanceOf(Date)
    const system = await latest('monitoring_system')
    expect(system?.process_uptime_seconds?.value).toBeGreaterThan(0)
    const mongo = await latest('monitoring_mongo_db')
    expect(mongo?.mongodb_server_status_operations_query).toMatchObject({ metricType: 'gauge' })
    expect(mongo?.mongodb_driver_pool_size?.value).toBeGreaterThanOrEqual(1)
    const events = await latest('monitoring_event')
    expect(Object.keys(events ?? {}).some(key => key.startsWith('event_http_request_completed_seconds__'))).toBe(true)
  })
})

describe.runIf(isInProcess())('request logging when the server closes', () => {
  it('finishes the log writes of the last request before the client is closed', async () => {
    const database = `${target().database}_closing_${randomBytes(3).toString('hex')}`
    await withDatabase(async main => seedUsersAndRoles(main.client.db(database), target().geodataDatabase))
    const server = await startExtraServer({ CONNECTION_DATABASE: database, REQUESTLOGGING_ENABLED: true })
    const response = await server.core.fetch(new Request('http://localhost/version'))
    const requestId = response.headers.get('x-request-id')
    await server.close()
    try {
      const entry = await withDatabase(main => main.client.db(database).collection('mc_request_logging').findOne({ requestId }))
      expect([entry?.methodName, entry?.responseCode]).toEqual(['version', 200])
    }
    finally {
      await withDatabase(main => main.client.db(database).dropDatabase())
    }
  })
})

describe('without the plugins', () => {
  it('has no monitoring routes and writes no request log', async () => {
    const token = await loginToken()
    expect((await call(token, 'GET', '/system/monitoring/jvm')).status).toBe(404)
    if (isInProcess()) {
      expect(await withDatabase(main => main.collection('mc_request_logging').countDocuments())).toBe(0)
    }
  })
})
