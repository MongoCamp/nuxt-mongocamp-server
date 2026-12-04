import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { defineMongocampCollection, mcp } from '../src'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 3.2.0 (plan 12 phase 34): the MCP endpoint through the SDK client — tools, the rights of the caller, read only by default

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

const notes = defineMongocampCollection({
  name: 'mcp_notes',
  schema: z.object({ text: z.string(), secret: z.string().optional(), status: z.enum(['open', 'done']).default('open') }),
  owner: true,
  fields: { secret: { read: ['hr'] } },
})

const roles = [{ name: 'writer', isAdmin: false, collectionGrants: [{ name: 'mcp_notes', read: true, write: true, administrate: false, grantType: 'COLLECTION' as const }] }]

type Text = Array<{ type: string, text: string }>

describe.runIf(await reachable())('MCP endpoint', () => {
  let server: TestServer

  beforeAll(async () => {
    server = await createMongocampTestServer({ collections: [notes], roles, users: [{ id: 'ann', roles: ['writer'] }, { id: 'bob', roles: ['writer'] }] })
    const ann = server.core.collection('mcp_notes', { user: 'ann' })
    await ann.insert({ text: 'ann open', secret: 's1' })
    await ann.insert({ text: 'ann done', status: 'done' })
    await server.core.collection('mcp_notes', { user: 'bob' }).insert({ text: 'bob note' })
  })
  afterAll(async () => {
    await server?.close()
  })

  /** An SDK client as a user (its token), through the fetch of the core. */
  async function connect(userId: 'ann' | 'admin'): Promise<Client> {
    const token = userId === 'admin' ? server.admin.token : (await server.as(userId)).token
    const transport = new StreamableHTTPClientTransport(new URL('http://test/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: (input, init) => server.core.fetch(new Request(input, init)),
    })
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(transport)
    return client
  }
  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args })
    const text = (result.content as Text)[0]!.text
    return { isError: result.isError === true, text, json: () => JSON.parse(text) as unknown }
  }

  it('is off until the feature is used', async () => {
    const response = await server.core.fetch(new Request('http://test/mcp', { method: 'POST', headers: { 'authorization': `Bearer ${server.admin.token}`, 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' }, body: '{}' }))
    expect(response.status).toBe(404)
    await server.core.use(mcp())
  })

  it('lists the read tools only, and refuses a request without credentials', async () => {
    const client = await connect('ann')
    const tools = (await client.listTools()).tools.map(tool => tool.name).sort()
    expect(tools).toEqual(['aggregate', 'count', 'describe_collection', 'find', 'get', 'list_collections'])
    expect((await call(client, 'insert', { collection: 'mcp_notes', document: { text: 'x' } })).isError).toBe(true)
    await client.close()
    const anonymous = await server.core.fetch(new Request('http://test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }))
    expect(anonymous.status).toBe(401)
  })

  it('finds, counts and gets with the scope and the field rules of the user', async () => {
    const client = await connect('ann')
    const listed = await call(client, 'list_collections')
    expect(listed.json()).toEqual([{ name: 'mcp_notes', declared: true, write: true }])
    const found = (await call(client, 'find', { collection: 'mcp_notes', sort: ['text'] })).json() as { count: number, documents: Array<Record<string, unknown>> }
    // bob's note is outside ann's scope, the secret field is hidden
    expect(found.count).toBe(2)
    expect(found.documents.map(document => document.text)).toEqual(['ann done', 'ann open'])
    expect(found.documents.every(document => !('secret' in document))).toBe(true)
    expect((await call(client, 'count', { collection: 'mcp_notes', filter: 'status:open' })).json()).toEqual({ count: 1 })
    const id = (found.documents[0]!._id as { $oid: string }).$oid
    expect((await call(client, 'get', { collection: 'mcp_notes', id })).json()).toMatchObject({ text: 'ann done' })
    const described = (await call(client, 'describe_collection', { collection: 'mcp_notes' })).json() as { name: string, hiddenForYou: string[], jsonSchema: unknown }
    expect(described).toMatchObject({ name: 'mcp_notes', hiddenForYou: ['secret'] })
    expect(described.jsonSchema).not.toBeNull()
    // the grants: no other collection
    expect((await call(client, 'find', { collection: 'mc_users' })).isError).toBe(true)
    await client.close()
  })

  it('aggregates in the scope and refuses denied stages', async () => {
    const client = await connect('ann')
    const grouped = (await call(client, 'aggregate', { collection: 'mcp_notes', pipeline: [{ $group: { _id: '$status', n: { $sum: 1 } } }, { $sort: { _id: 1 } }] })).json()
    expect(grouped).toEqual([{ _id: 'done', n: 1 }, { _id: 'open', n: 1 }])
    const out = await call(client, 'aggregate', { collection: 'mcp_notes', pipeline: [{ $out: 'stolen' }] })
    expect(out.isError).toBe(true)
    expect(out.text).toMatch(/403/)
    await client.close()
  })

  it('writes with mcp({ write: true }), validated and with the behaviours', async () => {
    server.core.context.mcp = { write: true }
    const client = await connect('ann')
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['insert', 'update']))
    const inserted = (await call(client, 'insert', { collection: 'mcp_notes', document: { text: 'from an agent' } })).json() as { insertedIds: string[] }
    const stored = await server.core.collection<{ owner: string, status: string }>('mcp_notes', { user: 'system' }).findById(inserted.insertedIds[0]!)
    expect(stored).toMatchObject({ owner: 'ann', status: 'open' })
    expect((await call(client, 'update', { collection: 'mcp_notes', id: inserted.insertedIds[0], changes: { status: 'done' } })).isError).toBe(false)
    const invalid = await call(client, 'insert', { collection: 'mcp_notes', document: { text: 7 } })
    expect(invalid.isError).toBe(true)
    expect(invalid.text).toMatch(/400/)
    await client.close()
  })
})
