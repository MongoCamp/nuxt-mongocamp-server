import { gunzipSync } from 'node:zlib'
import { MongoClient } from 'mongodb'
import { afterAll, describe, expect, it } from 'vitest'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 3.0.0 (plan 12 phase 20): RESPONSE_COMPRESSION (off by default) compresses JSON answers when the request accepts it; the answer is the same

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

describe.runIf(await reachable())('response compression', () => {
  const servers: TestServer[] = []
  afterAll(async () => {
    await Promise.all(servers.map(server => server.close()))
  })
  const seeded = async (config: Record<string, unknown>) => {
    const server = await createMongocampTestServer({ config, seed: { items: Array.from({ length: 200 }, (_, index) => ({ n: index, text: `item ${index} with some text` })) } })
    servers.push(server)
    return server
  }
  const list = (server: TestServer, headers: Record<string, string> = {}) => server.admin.fetch('/mongodb/collections/items/documents?rowsPerPage=200', { headers })

  it('is off by default', async () => {
    const server = await seeded({})
    const response = await list(server, { 'accept-encoding': 'gzip' })
    expect(response.headers.get('content-encoding')).toBeNull()
  })

  it('gzips JSON answers that accept it, with the same body and Vary, leaves others alone', async () => {
    const server = await seeded({ RESPONSE_COMPRESSION: true })
    const plain = await list(server)
    expect(plain.headers.get('content-encoding')).toBeNull()
    const text = await plain.text()
    const compressed = await list(server, { 'accept-encoding': 'br, gzip;q=0.8' })
    expect(compressed.headers.get('content-encoding')).toBe('gzip')
    expect(compressed.headers.get('vary')?.toLowerCase()).toContain('accept-encoding')
    expect(compressed.headers.get('x-pagination-count-rows')).toBe('200')
    const bytes = Buffer.from(await compressed.arrayBuffer())
    expect(bytes.length).toBeLessThan(text.length / 4)
    expect(gunzipSync(bytes).toString('utf8')).toBe(text)
    // gzip refused by q=0
    expect((await list(server, { 'accept-encoding': 'gzip;q=0' })).headers.get('content-encoding')).toBeNull()
  })
})
