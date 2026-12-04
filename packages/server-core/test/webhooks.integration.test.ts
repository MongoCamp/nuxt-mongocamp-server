import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { MongoClient } from 'mongodb'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { defineMongocampCollection, isInternalAddress, verifyWebhookSignature, webhooks } from '../src'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 3.0.0 (plan 12 phase 30): webhooks — signed deliveries through the queue, retries, switched off after failures, the SSRF guard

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

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

interface Received { headers: Record<string, string | string[] | undefined>, body: string }

/** A local receiver: answers the statuses of `answers` in order, then 200. */
async function receiver() {
  const received: Received[] = []
  const answers: number[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    request.on('end', () => {
      received.push({ headers: request.headers, body })
      response.statusCode = answers.shift() ?? 200
      response.end('ok')
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}/hook`, received, answers, close: () => new Promise<void>(resolve => server.close(() => resolve())) }
}

describe('internal addresses', () => {
  it('are private, loopback, link-local, unique local, also mapped into IPv6', () => {
    for (const address of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1']) {
      expect(isInternalAddress(address), address).toBe(true)
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isInternalAddress(address), address).toBe(false)
    }
  })
})

const notes = defineMongocampCollection({
  name: 'hook_notes',
  schema: z.object({ text: z.string(), salary: z.number().optional() }),
  fields: { salary: { read: ['hr'] } },
})

describe.runIf(await reachable())('webhooks', () => {
  let server: TestServer
  let hook: Awaited<ReturnType<typeof receiver>>

  beforeAll(async () => {
    server = await createMongocampTestServer({ collections: [notes], config: { WEBHOOKS_ALLOW_PRIVATE: true, WEBHOOKS_DISABLE_AFTER: 3, QUEUE_POLL_INTERVAL: 50 } })
    hook = await receiver()
  })
  afterAll(async () => {
    await server?.close()
    await hook?.close()
  })
  // a test that fails midway must not leave its webhook active for the next ones
  afterEach(async () => {
    const stored = await (await server.admin.fetch('/system/webhooks')).json() as Array<{ id: string, declared: boolean }>
    for (const webhook of stored.filter(entry => !entry.declared)) {
      await server.admin.fetch(`/system/webhooks/${webhook.id}`, { method: 'DELETE' })
    }
    hook.answers.length = 0
  })

  /** The delivery log of a webhook once it has `count` entries: it is written after the receiver answered. */
  const deliveriesOf = async <T>(id: string, count: number): Promise<T[]> => {
    let deliveries: T[] = []
    await until(async () => {
      deliveries = await (await server.admin.fetch(`/system/webhooks/${id}/deliveries`)).json() as T[]
      return deliveries.length >= count
    })
    return deliveries
  }

  it('delivers signed events with the ids, the current documents without fields that have read rules', async () => {
    const created = await (await server.admin.fetch('/system/webhooks', { method: 'POST', body: JSON.stringify({ url: hook.url, events: ['document:create', 'document:delete'], collections: ['hook_notes'], includeDocuments: true }) })).json() as { id: string, secret: string }
    expect(created.secret).toMatch(/^[\w-]{40,}$/)
    // the list never shows the secret
    const listed = await (await server.admin.fetch('/system/webhooks')).json() as Array<Record<string, unknown>>
    expect(listed[0]).toMatchObject({ id: created.id, active: true, declared: false })
    expect(listed[0]).not.toHaveProperty('secret')

    await server.admin.fetch('/mongodb/collections/hook_notes/documents', { method: 'PUT', body: JSON.stringify({ text: 'hello', salary: 100 }) })
    // another collection and another event: nothing
    await server.admin.fetch('/mongodb/collections/other_notes/documents', { method: 'PUT', body: JSON.stringify({ text: 'x' }) })
    await until(() => hook.received.length === 1)
    const [first] = hook.received
    expect(verifyWebhookSignature(created.secret, String(first!.headers['x-mongocamp-signature']), first!.body)).toBe(true)
    expect(verifyWebhookSignature('wrong', String(first!.headers['x-mongocamp-signature']), first!.body)).toBe(false)
    expect(first!.headers['x-mongocamp-event']).toBe('document:create')
    const body = JSON.parse(first!.body) as { event: string, collection: string, documentIds: unknown[], documents: Array<Record<string, unknown>> }
    expect(body).toMatchObject({ event: 'document:create', collection: 'hook_notes' })
    expect(body.documentIds).toHaveLength(1)
    expect(body.documents[0]).toMatchObject({ text: 'hello' })
    expect(body.documents[0]).not.toHaveProperty('salary')
    const deliveries = await deliveriesOf<{ ok: boolean, status: number }>(created.id, 1)
    expect(deliveries[0]).toMatchObject({ ok: true, status: 200 })
    await server.admin.fetch(`/system/webhooks/${created.id}`, { method: 'DELETE' })
  })

  it('retries a delivery that failed, and switches a webhook off after failures in a row', async () => {
    const created = await (await server.admin.fetch('/system/webhooks', { method: 'POST', body: JSON.stringify({ url: hook.url, events: ['*'], collections: ['hook_notes'] }) })).json() as { id: string }
    hook.received.length = 0
    hook.answers.push(500)
    await server.admin.fetch('/mongodb/collections/hook_notes/documents', { method: 'PUT', body: JSON.stringify({ text: 'retry' }) })
    await until(() => hook.received.length === 2)
    const deliveries = await deliveriesOf<{ ok: boolean, status: number, attempt: number }>(created.id, 2)
    expect(deliveries.map(delivery => [delivery.attempt, delivery.status])).toEqual([[2, 200], [1, 500]])

    // three failures in a row: off
    hook.answers.push(500, 500, 500)
    await server.admin.fetch('/mongodb/collections/hook_notes/documents', { method: 'PUT', body: JSON.stringify({ text: 'broken' }) })
    await until(async () => (await (await server.admin.fetch(`/system/webhooks/${created.id}`)).json() as { active: boolean }).active === false, 30_000)
    const off = await (await server.admin.fetch(`/system/webhooks/${created.id}`)).json() as { failures: number, disabledAt?: string }
    expect(off.failures).toBe(3)
    expect(off.disabledAt).toBeDefined()
    // switched on again: the failures start over
    expect(await (await server.admin.fetch(`/system/webhooks/${created.id}`, { method: 'PATCH', body: JSON.stringify({ active: true }) })).json()).toMatchObject({ active: true, failures: 0 })
    await server.admin.fetch(`/system/webhooks/${created.id}`, { method: 'DELETE' })
  }, 60_000)

  it('refuses URLs that are no http(s) and declares webhooks in code', async () => {
    expect((await server.admin.fetch('/system/webhooks', { method: 'POST', body: JSON.stringify({ url: 'file:///etc/passwd', events: ['*'] }) })).status).toBe(400)
    expect((await server.admin.fetch('/system/webhooks', { method: 'POST', body: JSON.stringify({ url: 'http://user:pw@example.org', events: ['*'] }) })).status).toBe(400)
    expect((await server.admin.fetch('/system/webhooks', { method: 'POST', body: JSON.stringify({ url: hook.url, events: ['document:explode'] }) })).status).toBe(400)
    hook.received.length = 0
    await server.core.use(webhooks([{ id: 'code', url: hook.url, events: ['document:delete'], collections: ['hook_notes'], secret: 'code-secret', active: true }]))
    const [note] = await server.core.collection<{ _id: unknown }>('hook_notes', { user: 'system' }).find({ rowsPerPage: 1 })
    await server.core.collection('hook_notes', { user: 'system' }).remove(note!._id as never)
    await until(() => hook.received.length >= 1)
    expect(hook.received).toHaveLength(1)
    expect(verifyWebhookSignature('code-secret', String(hook.received[0]!.headers['x-mongocamp-signature']), hook.received[0]!.body)).toBe(true)
    const listed = await (await server.admin.fetch('/system/webhooks')).json() as Array<{ id: string, declared: boolean }>
    expect(listed.find(entry => entry.id === 'code')).toMatchObject({ declared: true })
  }, 30_000)
})

describe.runIf(await reachable())('webhooks without WEBHOOKS_ALLOW_PRIVATE', () => {
  it('refuses an internal address before it connects', async () => {
    const server = await createMongocampTestServer({ collections: [notes], config: { QUEUE_POLL_INTERVAL: 50 } })
    const hook = await receiver()
    try {
      const created = await (await server.admin.fetch('/system/webhooks', { method: 'POST', body: JSON.stringify({ url: hook.url, events: ['*'], collections: ['hook_notes'] }) })).json() as { id: string }
      await server.admin.fetch('/mongodb/collections/hook_notes/documents', { method: 'PUT', body: JSON.stringify({ text: 'ssrf' }) })
      await until(async () => ((await (await server.admin.fetch(`/system/webhooks/${created.id}/deliveries`)).json()) as unknown[]).length > 0)
      const [delivery] = await (await server.admin.fetch(`/system/webhooks/${created.id}/deliveries`)).json() as Array<{ ok: boolean, status: number, error: string }>
      expect(delivery).toMatchObject({ ok: false, status: 0 })
      expect(delivery!.error).toMatch(/internal/)
      expect(hook.received).toHaveLength(0)
    }
    finally {
      await server.close()
      await hook.close()
    }
  })
})
