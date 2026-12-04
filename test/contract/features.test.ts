import { randomBytes } from 'node:crypto'
import { createHooks } from 'hookable'
import { describe, expect, it } from 'vitest'
import type { MongocampEvent, MongocampLogger, MongocampServer } from '@sfxcode/mongocamp-server-core'
import { connectHooks, metrics, requestLogging } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import { bearer, isInProcess, loginToken, startExtraServer, target, withDatabase } from './setup/target'

// 2.1.0: request logging and metrics are features that a host switches on (a Nitro plugin on mongocamp:ready), the events are Nitro hooks

describe.runIf(isInProcess())('features', () => {
  it('switches metrics on after the start; the routes answer 404 before', async () => {
    const server = await startExtraServer({})
    try {
      const token = await loginToken(adminCredentials, server.baseUrl)
      const runtime = () => server.core.fetch(new Request('http://localhost/system/monitoring/runtime', { headers: bearer(token) }))
      expect((await runtime()).status).toBe(404)
      await server.core.use(metrics())
      await server.core.use(metrics())
      expect((await runtime()).status).toBe(200)
    }
    finally {
      await server.close()
    }
  })

  it('writes the request log only after requestLogging() is used', async () => {
    // an own database: the main one must stay without request log (logging-metrics.test.ts)
    const database = `${target().database}_features_${randomBytes(3).toString('hex')}`
    const server = await startExtraServer({ CONNECTION_DATABASE: database })
    const marker = `/version?marker=${randomBytes(4).toString('hex')}`
    const logged = () => withDatabase(main => main.client.db(database).collection('mc_request_logging').countDocuments({ uri: { $regex: marker.replace('?', '\\?') } }))
    try {
      await server.core.fetch(new Request(`http://localhost${marker}`))
      await server.core.use(requestLogging())
      await server.core.fetch(new Request(`http://localhost${marker}`))
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(await logged()).toBe(1)
    }
    finally {
      await server.close()
      await withDatabase(main => main.client.db(database).dropDatabase())
    }
  })

  it('no longer switches the features on from REQUESTLOGGING_ENABLED / METRICS_ENABLED (removed in 3.0.0)', async () => {
    const warnings: string[] = []
    const logger: MongocampLogger = { info: () => {}, warn: message => warnings.push(message), error: () => {} }
    const server = await startExtraServer({ METRICS_ENABLED: true, REQUESTLOGGING_ENABLED: true }, { logger })
    try {
      const token = await loginToken(adminCredentials, server.baseUrl)
      expect((await server.core.fetch(new Request('http://localhost/system/monitoring/runtime', { headers: bearer(token) }))).status).toBe(404)
      expect(warnings.filter(warning => warning.includes('deprecated'))).toEqual([])
    }
    finally {
      await server.close()
    }
  })
})

describe.runIf(isInProcess())('events as hooks', () => {
  it('calls mongocamp:ready and mongocamp:<event>, and reads expensive parts only for hooks with a listener', async () => {
    const server = await startExtraServer({})
    const hooks = createHooks()
    const ready: MongocampServer[] = []
    const created: Array<MongocampEvent<'document:create'>> = []
    hooks.hook('mongocamp:ready', (core: MongocampServer) => {
      ready.push(core)
    })
    const stop = await connectHooks(server.core, hooks)
    try {
      expect(ready).toEqual([server.core])
      // nobody listens to the updates: the old values of the documents are not read
      expect(server.core.events.has('document:update')).toBe(false)
      hooks.hook('mongocamp:document:create', (event: MongocampEvent<'document:create'>) => {
        created.push(event)
      })
      expect(server.core.events.has('document:create')).toBe(true)

      const token = await loginToken(adminCredentials, server.baseUrl)
      const collection = `hooks_${randomBytes(3).toString('hex')}`
      await server.core.fetch(new Request(`http://localhost/mongodb/collections/${collection}/documents`, {
        method: 'PUT',
        headers: { ...bearer(token), 'content-type': 'application/json' },
        body: JSON.stringify({ n: 1 }),
      }))
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(created).toHaveLength(1)
      expect(created[0]).toMatchObject({ name: 'document:create', collectionName: collection, user: { userId: adminCredentials.user } })
      await server.core.fetch(new Request(`http://localhost/mongodb/collections/${collection}`, { method: 'DELETE', headers: bearer(token) }))

      stop()
      expect(server.core.events.has('document:create')).toBe(false)
    }
    finally {
      await server.close()
    }
  })

  it('calls a mongocamp:ready listener registered after the server is ready (3.1.0)', async () => {
    const server = await startExtraServer({})
    const hooks = createHooks()
    const stop = await connectHooks(server.core, hooks)
    try {
      const late = new Promise<MongocampServer>((resolve) => {
        hooks.hook('mongocamp:ready', (core: MongocampServer) => resolve(core))
      })
      expect(await late).toBe(server.core)
      // other hooks are registered as before
      const created: unknown[] = []
      hooks.hook('mongocamp:document:create', (event: unknown) => {
        created.push(event)
      })
      expect(server.core.events.has('document:create')).toBe(true)
      stop()
      let called = false
      hooks.hook('mongocamp:ready', () => {
        called = true
      })
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(called).toBe(false)
    }
    finally {
      await server.close()
    }
  })
})
