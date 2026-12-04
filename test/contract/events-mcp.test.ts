import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection, mcp, verifyWebhookSignature } from '@sfxcode/mongocamp-server-core'
import type { StaticServer } from './setup/static-server'
import { startStaticServer } from './setup/static-server'
import { isInProcess } from './setup/target'

// 3.0.0 (plan 12 phases 29, 30, 34): the queue, webhooks and the MCP endpoint over HTTP (details in the integration tests of server-core)

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

describe.runIf(isInProcess())('queue, webhooks and MCP over HTTP', () => {
  let server: StaticServer
  const received: Array<{ signature: string, body: string }> = []
  const receiver = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    request.on('end', () => {
      received.push({ signature: String(request.headers['x-mongocamp-signature']), body })
      response.end('ok')
    })
  })

  beforeAll(async () => {
    server = await startStaticServer('events_mcp', { WEBHOOKS_ALLOW_PRIVATE: true, QUEUE_POLL_INTERVAL: 50 })
    await server.core.use(collections([defineMongocampCollection({ name: 'event_notes', schema: z.object({ text: z.string() }) })]))
    await new Promise<void>(resolve => receiver.listen(0, '127.0.0.1', resolve))
  })
  afterAll(async () => {
    await server?.close()
    await new Promise(resolve => receiver.close(resolve))
  })

  it('runs a queued job and lists, retries and deletes jobs', async () => {
    const admin = await server.token('admin')
    let failing = true
    const stop = server.core.queue.handle('contract-job', () => {
      if (failing) {
        throw new Error('first run fails')
      }
    })
    const job = await server.core.enqueue('contract-job', { n: 1 }, { retries: 0 })
    await until(async () => ((await (await server.call(admin, 'GET', '/system/queue?state=failed&name=contract-job')).json()) as unknown[]).length === 1)
    failing = false
    expect((await server.call(admin, 'POST', `/system/queue/${job.id}/retry`)).status).toBe(200)
    await until(async () => ((await (await server.call(admin, 'GET', '/system/queue?state=done&name=contract-job')).json()) as unknown[]).length === 1)
    expect((await server.call(admin, 'DELETE', `/system/queue/${job.id}`)).status).toBe(200)
    expect((await server.call(await server.token('ann'), 'GET', '/system/queue')).status).toBe(403)
    stop()
  })

  it('answers 409 for deleting a running job and 404 for an unknown one (3.1.0)', async () => {
    const admin = await server.token('admin')
    let release!: () => void
    let started!: () => void
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    const stop = server.core.queue.handle('contract-slow-job', async () => {
      started()
      await new Promise<void>((done) => {
        release = done
      })
    })
    const job = await server.core.enqueue('contract-slow-job', {}, { retries: 0 })
    await running
    const refused = await server.call(admin, 'DELETE', `/system/queue/${job.id}`)
    expect(refused.status).toBe(409)
    expect((await refused.json() as { code: number }).code).toBe(4094)
    release()
    expect((await server.call(admin, 'DELETE', '/system/queue/0123456789abcdef01234567')).status).toBe(404)
    stop()
  })

  it('delivers a signed webhook and logs it', async () => {
    const admin = await server.token('admin')
    const { port } = receiver.address() as AddressInfo
    const created = await (await server.call(admin, 'POST', '/system/webhooks', { url: `http://127.0.0.1:${port}/hook`, events: ['document:create'], collections: ['event_notes'] })).json() as { id: string, secret: string }
    expect((await server.call(admin, 'GET', `/system/webhooks/${created.id}`)).status).toBe(200)
    await server.call(admin, 'PUT', '/mongodb/collections/event_notes/documents', { text: 'hooked' })
    await until(() => received.length === 1)
    expect(verifyWebhookSignature(created.secret, received[0]!.signature, received[0]!.body)).toBe(true)
    await until(async () => ((await (await server.call(admin, 'GET', `/system/webhooks/${created.id}/deliveries`)).json()) as unknown[]).length === 1)
    expect(await (await server.call(admin, 'PATCH', `/system/webhooks/${created.id}`, { active: false })).json()).toMatchObject({ active: false })
    expect((await server.call(admin, 'DELETE', `/system/webhooks/${created.id}`)).status).toBe(200)
  })

  it('answers MCP requests with the tools of the user', async () => {
    await server.core.use(mcp())
    const ann = await server.token('ann')
    // the transport needs the accept header of a client
    const post = (body: unknown) => fetch(`${server.baseUrl}/mcp`, { method: 'POST', headers: { 'authorization': `Bearer ${ann}`, 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' }, body: JSON.stringify(body) })
    const initialized = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'contract', version: '1' } } })
    expect(initialized.status).toBe(200)
    const tools = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })).json() as { result: { tools: Array<{ name: string }> } }
    expect(tools.result.tools.map(tool => tool.name)).toContain('find')
    const found = await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'find', arguments: { collection: 'event_notes' } } })).json() as { result: { content: Array<{ text: string }> } }
    expect(JSON.parse(found.result.content[0]!.text)).toMatchObject({ count: 1 })
  })
})
