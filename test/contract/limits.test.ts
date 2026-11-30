import { randomBytes } from 'node:crypto'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { documentsPath } from './setup/http'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, request, startExtraServer } from './setup/target'

// 2.5.0 (plan 06): the limits of a request. BODY_MAX_BYTES (64 MiB) and WATCH_QUEUE_MAX (1000) are on by default, PAGING_MAX_ROWS,
// EXPORT_MAX_DOCUMENTS and GRIDFS_UPLOAD_MAX_BYTES are opt-in (0). Checked with small values on an extra server.

const suffix = randomBytes(4).toString('hex')
const collection = `limits_${suffix}`
const bucket = `limits_${suffix}`

describe.runIf(isInProcess())('limits of a request', () => {
  let server: ExtraServer
  let token: string
  const send = (method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}) =>
    request(path, { method, headers: { ...bearer(token), ...headers }, ...(body !== undefined ? { body } : {}) }, server.baseUrl)
  const json = (method: string, path: string, body: unknown) => send(method, path, JSON.stringify(body), { 'content-type': 'application/json' })

  beforeAll(async () => {
    server = await startExtraServer({ BODY_MAX_BYTES: 2048, PAGING_MAX_ROWS: 3, EXPORT_MAX_DOCUMENTS: 4, GRIDFS_UPLOAD_MAX_BYTES: 100 })
    token = await loginToken(undefined, server.baseUrl)
    expect((await json('PUT', documentsPath(collection, '/many/insert'), Array.from({ length: 10 }, (_, n) => ({ n })))).status).toBe(200)
  })

  afterAll(async () => {
    await send('DELETE', `/mongodb/collections/${collection}`)
    await send('DELETE', `/mongodb/buckets/${bucket}`)
    await server?.close()
  })

  it('tells every user the limits in the capabilities (2.6.0)', async () => {
    const { limits } = await (await send('GET', '/system/capabilities')).json() as { limits: Record<string, number> }
    expect(limits).toMatchObject({ bodyMaxBytes: 2048, pagingMaxRows: 3, exportMaxDocuments: 4, gridfsUploadMaxBytes: 100 })
  })

  it('BODY_MAX_BYTES: 413 for a larger body, with and without content-length; a body at the limit is read', async () => {
    const large = JSON.stringify({ text: 'x'.repeat(4096) })
    const declared = await json('PUT', documentsPath(collection), { text: 'x'.repeat(4096) })
    expect(declared.status).toBe(413)
    expect(declared.headers.get('x-error-message')).toBe('the body of the request is greater than BODY_MAX_BYTES')
    // 2.6.0: an own code for each limit
    expect(declared.headers.get('x-error-code')).toBe('4131')
    // a streamed body has no content-length: it is cut at the limit
    const streamed = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(large))
        controller.close()
      },
    })
    const chunked = await request(documentsPath(collection), { method: 'PUT', headers: { ...bearer(token), 'content-type': 'application/json' }, body: streamed, duplex: 'half' } as RequestInit, server.baseUrl)
    expect(chunked.status).toBe(413)
    const fits = JSON.stringify({ text: 'y'.repeat(2048 - 11) })
    expect(new TextEncoder().encode(fits).byteLength).toBe(2048)
    expect((await send('PUT', documentsPath(collection), fits, { 'content-type': 'application/json' })).status).toBe(200)
    await json('DELETE', documentsPath(collection, '/many/delete'), { text: { $exists: true } })
  })

  it('PAGING_MAX_ROWS: a larger rowsPerPage reads at most that many, the headers show the rows used', async () => {
    const response = await send('GET', documentsPath(collection, '?rowsPerPage=50&sort=n'))
    expect(response.status).toBe(200)
    expect(await response.json()).toHaveLength(3)
    expect(response.headers.get('x-pagination-rows-per-page')).toBe('3')
    expect(response.headers.get('x-pagination-count-pages')).toBe('4')
    expect(await (await send('GET', documentsPath(collection, '?rowsPerPage=2'))).json()).toHaveLength(2)
  })

  it('EXPORT_MAX_DOCUMENTS: caps an export with or without limit', async () => {
    const lines = async (query: string) => (await (await send('GET', documentsPath(collection, `/export?format=ndjson${query}`))).text()).trim().split('\n')
    expect(await lines('')).toHaveLength(4)
    expect(await lines('&limit=100')).toHaveLength(4)
    expect(await lines('&limit=2')).toHaveLength(2)
  })

  it('EXPORT_MAX_DOCUMENTS: a capped export says so in the end marker and the header (2.6.0)', async () => {
    const exported = async (query: string) => {
      const response = await send('GET', documentsPath(collection, `/export?trailer=true${query}`))
      return { header: response.headers.get('x-export-max-documents'), lines: (await response.text()).trim().split(/\r?\n/) }
    }
    const ndjson = await exported('&format=ndjson')
    expect(ndjson.header).toBe('4')
    expect(ndjson.lines).toHaveLength(5)
    expect(JSON.parse(ndjson.lines.at(-1)!)).toEqual({ $end: true, count: 4, capped: true })
    expect((await exported('&format=csv')).lines.at(-1)).toBe('# end 4 capped')
    // a limit within the cap or exactly the matching documents: not capped
    expect(JSON.parse((await exported('&format=ndjson&limit=2')).lines.at(-1)!)).toEqual({ $end: true, count: 2 })
    expect(JSON.parse((await exported('&format=ndjson&filter=n:[0 TO 3]')).lines.at(-1)!)).toEqual({ $end: true, count: 4 })
    const json = await exported('&format=json')
    expect(json.header).toBe('4')
    expect(JSON.parse(json.lines.join('\n'))).toHaveLength(4)
  })

  it('GRIDFS_UPLOAD_MAX_BYTES: 413 for a larger file, nothing stays in the bucket', async () => {
    const upload = async (bytes: number) => {
      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(bytes)]), `f${bytes}.bin`)
      return send('PUT', `/mongodb/buckets/${bucket}/files`, form)
    }
    const tooLarge = await upload(1000)
    expect(tooLarge.status).toBe(413)
    expect(tooLarge.headers.get('x-error-code')).toBe('4132')
    expect((await upload(101)).status).toBe(413)
    expect((await upload(100)).status).toBe(200)
    const files = await (await send('GET', `/mongodb/buckets/${bucket}/files`)).json() as Array<{ filename: string }>
    expect(files.map(file => file.filename)).toEqual(['f100.bin'])
  })

  it('PAGING_MAX_ROWS: applies to the file lists of buckets too (2.6.0)', async () => {
    for (let index = 0; index < 4; index++) {
      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(10)]), `p${index}.bin`)
      expect((await send('PUT', `/mongodb/buckets/${bucket}/files`, form)).status).toBe(200)
    }
    const listed = await send('GET', `/mongodb/buckets/${bucket}/files?rowsPerPage=50`)
    expect([((await listed.json()) as unknown[]).length, listed.headers.get('x-pagination-rows-per-page')]).toEqual([3, '3'])
    const searched = await json('POST', `/mongodb/buckets/${bucket}/files/search?rowsPerPage=50`, { filter: 'filename:p*' })
    expect(((await searched.json()) as unknown[]).length).toBe(3)
  })
})

const replicaSetUrl = process.env.MONGO_RS_URL

describe.runIf(isInProcess() && replicaSetUrl !== undefined)('WATCH_QUEUE_MAX (replica set)', () => {
  let server: ExtraServer
  let client: MongoClient
  const watched = `limits_watch_${suffix}`

  beforeAll(async () => {
    const users = [{ userId: 'limits_admin', password: 'limits-admin-password', roles: ['limitsAdmin'] }]
    const roles = [{ name: 'limitsAdmin', isAdmin: true, collectionGrants: [] }]
    // an own database: the one of watch.test.ts on the replica set is dropped when that file ends
    server = await startExtraServer({ CONNECTION_DATABASE: `limits_watch_${suffix}`, WATCH_QUEUE_MAX: 1, AUTH_HANDLER: 'static', AUTH_USERS: JSON.stringify(users), AUTH_ROLES: JSON.stringify(roles) }, { featureSwitches: false, connectionUri: replicaSetUrl })
    client = new MongoClient(replicaSetUrl!)
    await client.connect()
  })

  afterAll(async () => {
    await client?.db(server.core.context.database.db().databaseName).dropDatabase().catch(() => undefined)
    await client?.close()
    await server?.close()
  })

  it('a client that does not keep up gets reset and the stream ends', async () => {
    const token = await loginToken({ user: 'limits_admin', password: 'limits-admin-password' }, server.baseUrl)
    const response = await request(documentsPath(watched, '/watch'), { headers: bearer(token) }, server.baseUrl)
    expect(response.status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 200))
    await client.db(server.core.context.database.db().databaseName).collection(watched).insertMany(Array.from({ length: 200 }, (_, n) => ({ n })))
    // the stream ends after the reset: the whole body can be read
    const text = await Promise.race([response.text(), new Promise<string>(resolve => setTimeout(() => resolve('timeout'), 5000))])
    expect(text).toContain('event: reset')
  })
})
