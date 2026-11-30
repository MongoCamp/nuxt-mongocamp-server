import { ObjectId } from 'bson'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { Ref } from 'vue'
import { ResponseError } from '../src/runtime/api'
import { createSseParser } from '../src/runtime/utils/sse'

// 2.3.0 (plan 04 phase 12): the live list, Server-Sent Events read with fetch, polling without a replica set

interface LiveOrder { _id?: ObjectId, customer: string, qty: number }
declare global {
  interface MongocampCollections { live_orders: LiveOrder, live_customers: { _id: ObjectId, name: string } }
  interface MongocampCollectionRefs { live_orders: { customer: 'live_customers' } }
}

const documentApi = { listDocuments: vi.fn() }
const nuxtApp = {}
vi.mock('#app', () => ({ useRuntimeConfig: () => ({ public: { mongocamp: { paginationSize: 25 } } }), useNuxtApp: () => nuxtApp }))
vi.mock('../src/runtime/composables/mongocampApi', () => ({ useMongocampApi: () => ({ documentApi }) }))
vi.mock('../src/runtime/composables/mongocampUrl', () => ({ useMongocampUrl: () => 'http://api.local' }))
vi.mock('../src/runtime/composables/mongocampStorage', async () => {
  const { ref } = await import('vue')
  const session = ref({ token: 'tok', profile: { user: 'u', isAdmin: false } })
  return { useMongocampStorage: () => session }
})

const { useMongocampLive } = await import('../src/runtime/composables/mongocampLive')

const a = new ObjectId()
const b = new ObjectId()
const wire = (id: ObjectId, customer: string, qty = 1) => ({ _id: { $oid: id.toHexString() }, customer, qty })

/** A fetch response with an SSE body that the test writes to. */
function sseResponse() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start: (c) => {
      controller = c
    },
  })
  const encoder = new TextEncoder()
  return {
    response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    send: (event: string, data: unknown, id = 'token-1') => controller.enqueue(encoder.encode(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
    raw: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  }
}
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  documentApi.listDocuments.mockReset()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('sse parser', () => {
  it('parses events across chunks, skips comments, joins data lines', () => {
    const events: unknown[] = []
    const parse = createSseParser(event => events.push(event))
    parse(': open\n\nid: 1\nevent: up')
    parse('sert\ndata: {"a":\ndata: 1}\n\n')
    parse('event: reset\r\n\r\n')
    expect(events).toEqual([{ id: '1', event: 'upsert', data: '{"a":\n1}' }, { event: 'reset', data: '' }])
  })

  it('gives the same events however a CRLF stream is cut into chunks (2.5.0)', () => {
    const stream = 'id: 1\r\nevent: upsert\r\ndata: {"a":1}\r\n\r\n: ping\r\n\r\nid: 2\r\nevent: remove\r\ndata: {"b":2}\r\n\r\n'
    const all: unknown[] = []
    createSseParser(event => all.push(event))(stream)
    expect(all).toHaveLength(2)
    for (let cut = 1; cut < stream.length; cut++) {
      for (let second = cut + 1; second < stream.length; second += 7) {
        const events: unknown[] = []
        const parse = createSseParser(event => events.push(event))
        parse(stream.slice(0, cut))
        parse(stream.slice(cut, second))
        parse(stream.slice(second))
        expect(events, `cut at ${cut} and ${second}`).toEqual(all)
      }
    }
  })
})

describe('useMongocampLive', () => {
  it('loads the list and patches it with upsert and remove, sending the token and the filter', async () => {
    documentApi.listDocuments.mockResolvedValue([wire(a, 'Ada')])
    const stream = sseResponse()
    fetchMock.mockResolvedValue(stream.response)
    const live = useMongocampLive('live_orders', { filter: 'qty:[1 TO *]', immediate: false })
    await live.start()
    await tick()
    expect(fetchMock).toHaveBeenCalledWith('http://api.local/mongodb/collections/live_orders/documents/watch?filter=qty%3A%5B1+TO+*%5D', expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer tok' }) }))
    expect(live.status.value).toBe('live')
    expect(live.documents.value.map(document => document.customer)).toEqual(['Ada'])
    stream.send('upsert', { id: { $oid: b.toHexString() }, document: wire(b, 'Bob') })
    stream.send('upsert', { id: { $oid: a.toHexString() }, document: wire(a, 'Ada', 5) })
    await tick(5)
    expect(live.documents.value.map(document => [document.customer, document.qty])).toEqual([['Ada', 5], ['Bob', 1]])
    expect(live.documents.value[1]!._id).toBeInstanceOf(ObjectId)
    stream.send('remove', { id: { $oid: a.toHexString() } })
    await tick(5)
    expect(live.documents.value.map(document => document.customer)).toEqual(['Bob'])
    live.stop()
    expect(live.status.value).toBe('stopped')
  })

  it('loads the page again on a change in refetch mode (sort), and on reset', async () => {
    documentApi.listDocuments.mockResolvedValue([])
    const stream = sseResponse()
    fetchMock.mockResolvedValue(stream.response)
    const live = useMongocampLive('live_orders', { sort: ['-qty'], immediate: false })
    await live.start()
    await tick()
    expect(documentApi.listDocuments).toHaveBeenCalledTimes(1)
    stream.send('upsert', { id: 1, document: { _id: 1 } })
    stream.send('upsert', { id: 2, document: { _id: 2 } })
    await tick(300)
    // two changes, one load (debounced)
    expect(documentApi.listDocuments).toHaveBeenCalledTimes(2)
    stream.send('reset', {})
    await tick(5)
    expect(documentApi.listDocuments).toHaveBeenCalledTimes(3)
    live.stop()
  })

  it('reconnects after a lost connection and resumes after the last event', async () => {
    documentApi.listDocuments.mockResolvedValue([])
    const first = sseResponse()
    const second = sseResponse()
    fetchMock.mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response)
    const live = useMongocampLive('live_orders', { immediate: false })
    await live.start()
    await tick()
    first.send('upsert', { id: 7, document: { _id: 7 } }, 'resume-here')
    await tick(5)
    first.end()
    await tick(1100)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]![1].headers['last-event-id']).toBe('resume-here')
    live.stop()
  })

  it('does not grow a patched list beyond its rows: a new document on a full list loads the page (2.5.0)', async () => {
    documentApi.listDocuments.mockResolvedValue([wire(a, 'Ada')])
    const stream = sseResponse()
    fetchMock.mockResolvedValue(stream.response)
    const live = useMongocampLive('live_orders', { rowsPerPage: 1, immediate: false })
    await live.start()
    await tick()
    stream.send('upsert', { id: { $oid: b.toHexString() }, document: wire(b, 'Bob') })
    await tick(300)
    expect(live.documents.value).toHaveLength(1)
    expect(documentApi.listDocuments).toHaveBeenCalledTimes(2)
    // a change of a document in the list is still patched
    stream.send('upsert', { id: { $oid: a.toHexString() }, document: wire(a, 'Ada', 9) })
    await tick(5)
    expect(live.documents.value[0]!.qty).toBe(9)
    live.stop()
  })

  it('reports an event that is no JSON and stays connected (2.5.0)', async () => {
    documentApi.listDocuments.mockResolvedValue([])
    const stream = sseResponse()
    fetchMock.mockResolvedValue(stream.response)
    const live = useMongocampLive('live_orders', { immediate: false })
    await live.start()
    await tick()
    stream.raw('id: t2\nevent: upsert\ndata: {not json\n\n')
    await tick(5)
    expect(live.error.value?.message).toContain('no JSON')
    expect(live.status.value).toBe('live')
    // the next event is applied on the same stream
    stream.send('upsert', { id: { $oid: b.toHexString() }, document: wire(b, 'Bob') })
    await tick(5)
    expect(live.documents.value.map(document => document.customer)).toEqual(['Bob'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    live.stop()
  })

  it('opens no stream when the first load is not allowed (401 / 403, 2.5.0)', async () => {
    documentApi.listDocuments.mockRejectedValue(new ResponseError(new Response('{"msg":"user not authorized","code":4011}', { status: 401 }), 'failed'))
    const live = useMongocampLive('live_orders', { immediate: false })
    await live.start()
    await tick()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(live.status.value).toBe('error')
    expect(live.error.value).toMatchObject({ status: 401 })
  })

  it('polls without a replica set (501), and stops on 401', async () => {
    documentApi.listDocuments.mockResolvedValue([])
    fetchMock.mockResolvedValue(new Response('', { status: 501 }))
    const polled = useMongocampLive('live_orders', { pollInterval: 50, immediate: false })
    await polled.start()
    await tick(130)
    expect(polled.status.value).toBe('polling')
    expect(documentApi.listDocuments.mock.calls.length).toBeGreaterThanOrEqual(3)
    polled.stop()

    fetchMock.mockResolvedValue(new Response('', { status: 401, headers: { 'x-error-message': 'user not authorized' } }))
    const refused = useMongocampLive('live_orders', { immediate: false })
    await refused.start()
    await tick(5)
    expect(refused.status.value).toBe('error')
    expect(refused.error.value?.message).toBe('user not authorized')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    refused.stop()
  })

  it('expands the references of the load and of each upsert (2.4.0)', async () => {
    documentApi.listDocuments.mockResolvedValue([])
    const stream = sseResponse()
    fetchMock.mockResolvedValue(stream.response)
    const live = useMongocampLive('live_orders', { expand: ['customer'], immediate: false })
    await live.start()
    await tick()
    expect(documentApi.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ expand: ['customer'] }))
    expect(fetchMock.mock.calls[0]![0]).toBe('http://api.local/mongodb/collections/live_orders/documents/watch?expand=customer')
    stream.send('upsert', { id: { $oid: a.toHexString() }, document: { _id: { $oid: a.toHexString() }, qty: 1, customer: { _id: { $oid: b.toHexString() }, name: 'Ada' } } })
    await tick(5)
    expect(live.documents.value[0]!.customer).toMatchObject({ name: 'Ada' })
    expect(live.documents.value[0]!.customer!._id).toBeInstanceOf(ObjectId)
    live.stop()
    expectTypeOf(live.documents).toEqualTypeOf<Ref<Array<{ _id?: ObjectId, qty: number, customer: { _id: ObjectId, name: string } | null }>>>()
  })

  it('types the documents of a declared collection', () => {
    const live = useMongocampLive('live_orders', { immediate: false })
    expectTypeOf(live.documents).toEqualTypeOf<Ref<LiveOrder[]>>()
    expectTypeOf(useMongocampLive<{ text: string }>('notes', { immediate: false }).documents).toEqualTypeOf<Ref<Array<{ text: string }>>>()
  })
})
