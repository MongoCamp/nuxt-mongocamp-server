import { context as otelContext, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { tracing } from '@sfxcode/mongocamp-server-core'
import type { StaticServer } from './setup/static-server'
import { startStaticServer } from './setup/static-server'
import { isInProcess, request } from './setup/target'

// 2.11.0 (plan 11 phases 11–14): health, rate limiting, backups and tracing over HTTP

const login = (server: StaticServer, userId: string, password: string, headers: Record<string, string> = {}) =>
  request('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ userId, password }) }, server.baseUrl)

describe('health endpoints', () => {
  it('answers live and ready without authentication', async () => {
    const live = await request('/health/live')
    expect(live.status).toBe(200)
    expect(await live.json()).toEqual({ status: 'ok', checks: [] })
    const ready = await request('/health/ready')
    expect(ready.status).toBe(200)
    expect((await ready.json() as { checks: Array<{ name: string }> }).checks.map(check => check.name)).toEqual(['mongodb', 'migrations', 'shutdown'])
  })
})

describe.runIf(isInProcess())('rate limiting', () => {
  let server: StaticServer

  beforeAll(async () => {
    server = await startStaticServer('ratelimit', { RATE_LIMIT_LOGIN: '3/15m', RATE_LIMIT_REQUESTS: '30/1m', RATE_LIMIT_TRUSTED_PROXIES: ['127.0.0.1', '::1', '::ffff:127.0.0.1'] })
  })
  afterAll(async () => {
    await server?.close()
  })

  it('limits failed logins per user and address, reads X-Forwarded-For of a trusted proxy', async () => {
    const from = (address: string) => ({ 'x-forwarded-for': address })
    for (let i = 0; i < 3; i++) {
      expect((await login(server, 'ann', 'wrong', from('198.51.100.1'))).status).toBe(401)
    }
    const limited = await login(server, 'ann', 'static-ann', from('198.51.100.1'))
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/)
    expect((await login(server, 'ann', 'static-ann', from('198.51.100.2'))).status).toBe(200)
    const capabilities = await (await server.call(await server.token('bob'), 'GET', '/system/capabilities')).json() as { limits: Record<string, unknown> }
    expect(capabilities.limits).toMatchObject({ rateLimitLogin: '3/15m', rateLimitRequests: '30/1m' })
  })

  it('limits the requests of one caller', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 32; i++) {
      statuses.push((await request('/version', { headers: { 'x-auth-apikey': 'limited-key' } }, server.baseUrl)).status)
    }
    expect(statuses.filter(status => status === 429).length).toBeGreaterThan(0)
  })
})

describe.runIf(isInProcess())('backups', () => {
  let server: StaticServer

  beforeAll(async () => {
    server = await startStaticServer('backups', { BACKUP_COLLECTIONS: ['items'] })
    await server.core.context.database.db().collection('items').insertMany([{ n: 1 }, { n: 2 }])
  })
  afterAll(async () => {
    await server?.close()
  })

  it('writes and lists backups for administrators', async () => {
    const admin = await server.token('admin')
    const written = await server.call(admin, 'POST', '/system/backups')
    expect(written.status).toBe(200)
    const manifest = await written.json() as { id: string, collections: Array<{ name: string, count: number }> }
    expect(manifest.collections).toEqual([expect.objectContaining({ name: 'items', count: 2 })])
    const list = await (await server.call(admin, 'GET', '/system/backups')).json() as Array<{ id: string }>
    expect(list.map(entry => entry.id)).toEqual([manifest.id])
    expect((await server.call(await server.token('ann'), 'GET', '/system/backups')).status).toBe(403)
  })
})

describe.runIf(isInProcess())('tracing', () => {
  const exporter = new InMemorySpanExporter()
  let server: StaticServer

  beforeAll(async () => {
    otelContext.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
    propagation.setGlobalPropagator(new W3CTraceContextPropagator())
    trace.setGlobalTracerProvider(new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }))
    server = await startStaticServer('tracing', { OTEL_ENABLED: true, OTEL_HASH_USER_ID: false })
    await server.core.use(tracing())
  })
  afterAll(async () => {
    await server?.close()
    trace.disable()
    otelContext.disable()
    propagation.disable()
  })

  it('traces requests with their MongoDB commands', async () => {
    const ann = await server.token('ann')
    exporter.reset()
    await server.call(ann, 'PUT', '/mongodb/collections/traced/documents', { a: 1 })
    await server.call(ann, 'GET', '/mongodb/buckets/photos/files')
    await server.call(ann, 'GET', '/mongodb/collections/missing_route_x/nothing')
    const spans = exporter.getFinishedSpans()
    const insert = spans.find(span => span.name === 'PUT insert')!
    expect(insert.attributes).toMatchObject({ 'mongocamp.collection': 'traced', 'enduser.id': 'ann' })
    expect(spans.some(span => span.attributes['mongocamp.bucket'] === 'photos')).toBe(true)
    expect(spans.some(span => span.parentSpanContext?.spanId === insert.spanContext().spanId && span.attributes['db.system.name'] === 'mongodb')).toBe(true)
  })
})
