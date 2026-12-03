import { context as otelContext, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrations, tracing } from '../src'
import { hashedUserId } from '../src/features/tracing'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 2.11.0 (plan 11 phase 12): OpenTelemetry — a span per request with MongoDB command spans inside, traceparent, migrations

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'

async function reachable(): Promise<boolean> {
  const client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 1000 })
  try {
    await client.connect()
    return true
  }
  catch {
    return false
  }
  finally {
    await client.close()
  }
}

describe.runIf(await reachable())('tracing', () => {
  const exporter = new InMemorySpanExporter()
  let server: TestServer

  beforeAll(async () => {
    otelContext.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
    propagation.setGlobalPropagator(new W3CTraceContextPropagator())
    trace.setGlobalTracerProvider(new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }))
    server = await createMongocampTestServer({ config: { OTEL_ENABLED: true } })
  })
  afterAll(async () => {
    await server?.close()
    trace.disable()
    otelContext.disable()
    propagation.disable()
  })

  it('makes no spans before the feature is used', async () => {
    exporter.reset()
    await server.admin.fetch('/mongodb/collections/traced/documents')
    expect(exporter.getFinishedSpans()).toEqual([])
  })

  it('traces a request with its MongoDB commands, the operation, the collection and the hashed user', async () => {
    await server.core.use(tracing())
    exporter.reset()
    const response = await server.admin.fetch('/mongodb/collections/traced/documents', { method: 'PUT', body: JSON.stringify({ name: 'x' }) })
    expect(response.status).toBe(200)
    const spans = exporter.getFinishedSpans()
    const request = spans.find(span => span.name === 'PUT insert')!
    expect(request).toBeDefined()
    expect(request.attributes).toMatchObject({ 'http.request.method': 'PUT', 'mongocamp.operation': 'insert', 'mongocamp.collection': 'traced', 'http.response.status_code': 200, 'enduser.id': hashedUserId('admin') })
    const insert = spans.find(span => span.name.startsWith('insert ') && span.attributes['db.collection.name'] === 'traced')!
    expect(insert.parentSpanContext?.spanId).toBe(request.spanContext().spanId)
    expect(insert.spanContext().traceId).toBe(request.spanContext().traceId)
  })

  it('continues an incoming traceparent and logs the trace id', async () => {
    exporter.reset()
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736'
    const logged: Record<string, unknown>[] = []
    const request = new Request('http://test/mongodb/collections/traced/documents', { headers: { authorization: `Bearer ${server.admin.token}`, traceparent: `00-${traceId}-00f067aa0ba902b7-01` } })
    await server.core.fetch(request, { log: { set: fields => logged.push(fields) } })
    const span = exporter.getFinishedSpans().find(entry => entry.name === 'GET listDocuments')!
    expect(span.spanContext().traceId).toBe(traceId)
    expect(span.parentSpanContext?.spanId).toBe('00f067aa0ba902b7')
    expect(logged).toContainEqual({ traceId })
  })

  it('runs migrations in spans', async () => {
    exporter.reset()
    await server.core.use(migrations([{ id: '2026-12-01-traced', up: async ({ db }) => {
      await db.collection('traced').updateMany({}, { $set: { migrated: true } })
    } }]))
    const spans = exporter.getFinishedSpans()
    const migration = spans.find(span => span.name === 'migration up 2026-12-01-traced')!
    expect(migration).toBeDefined()
    expect(spans.some(span => span.name.startsWith('update ') && span.parentSpanContext?.spanId === migration.spanContext().spanId)).toBe(true)
  })
})
