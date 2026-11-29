import { Decimal128, ObjectId } from 'bson'
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { Ref } from 'vue'
import { ResponseError } from '../src/runtime/api'

// 2.3.0 (plan 03 phase 12): the typed collection composable, documents decoded from and encoded to Extended JSON

interface TestOrder {
  _id?: ObjectId
  customer: string
  qty: number
  createdAt: Date
  price?: Decimal128
}

declare global {
  interface MongocampCollections {
    test_orders: TestOrder
  }
  interface MongocampCollectionInputs {
    test_orders: Omit<TestOrder, 'qty'> & { qty?: number }
  }
}

const documentApi = {
  listDocuments: vi.fn(),
  listDocumentsRaw: vi.fn(),
  getDocument: vi.fn(),
  insert: vi.fn(),
  insertMany: vi.fn(),
  update: vi.fn(),
  updateDocumentPartial: vi.fn(),
  _delete: vi.fn(),
  getDocumentHistory: vi.fn(),
}

vi.mock('#app', () => ({
  useRuntimeConfig: () => ({ public: { mongocamp: { paginationSize: 25 } } }),
}))

vi.mock('../src/runtime/composables/mongocampApi', () => ({
  useMongocampApi: () => ({ documentApi }),
}))

const { useMongocampCollection } = await import('../src/runtime/composables/mongocampCollection')
const { useMongocampApiCollection } = await import('../src/runtime/composables/mongocampApiCollection')
const { usePaginatedFind } = await import('../src/runtime/composables/mongocampSearch')

const id = new ObjectId()
/** A document as the server sends it: relaxed Extended JSON. */
const wire = { _id: { $oid: id.toHexString() }, customer: 'c', qty: 2, createdAt: { $date: '2026-01-02T03:04:05Z' }, price: { $numberDecimal: '9.50' } }

function errorResponse(status: number, body: unknown): ResponseError {
  return new ResponseError(new Response(JSON.stringify(body), { status }), 'failed')
}

beforeEach(() => {
  Object.values(documentApi).forEach(fn => fn.mockReset())
})

describe('useMongocampCollection', () => {
  it('decodes the documents of a find: ObjectId, Date and Decimal128 as values, with the default rows', async () => {
    documentApi.listDocuments.mockResolvedValue([wire])
    const documents = await useMongocampCollection('test_orders').find({ filter: 'customer:c', sort: ['-qty'] })
    expect(documentApi.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ collectionName: 'test_orders', filter: 'customer:c', sort: ['-qty'], page: 1, rowsPerPage: 25 }))
    expect(documents[0]!._id).toBeInstanceOf(ObjectId)
    expect(documents[0]!._id!.equals(id)).toBe(true)
    expect(documents[0]!.createdAt).toEqual(new Date('2026-01-02T03:04:05Z'))
    expect(documents[0]!.price).toBeInstanceOf(Decimal128)
  })

  it('reads the counts of a page from the pagination headers', async () => {
    documentApi.listDocumentsRaw.mockResolvedValue({
      raw: new Response('[]', { headers: { 'x-pagination-count-rows': '51', 'x-pagination-count-pages': '3' } }),
      value: async () => [wire],
    })
    const page = await useMongocampCollection('test_orders').findPage({ page: 2, rowsPerPage: 25 })
    expect(page).toMatchObject({ page: 2, rowsPerPage: 25, countRows: 51, countPages: 3 })
    expect(page.documents[0]!.createdAt).toBeInstanceOf(Date)
  })

  it('finds by id (ObjectId, document or text) and answers null for a missing document', async () => {
    documentApi.getDocument.mockResolvedValueOnce(wire)
    expect((await useMongocampCollection('test_orders').findById(id))?.customer).toBe('c')
    expect(documentApi.getDocument).toHaveBeenCalledWith({ collectionName: 'test_orders', documentId: id.toHexString() })
    documentApi.getDocument.mockRejectedValueOnce(errorResponse(404, { code: -1, msg: 'could not find document', additionalInfo: '' }))
    expect(await useMongocampCollection('test_orders').findById({ _id: id })).toBeNull()
  })

  it('encodes the documents it writes as Extended JSON', async () => {
    documentApi.insert.mockResolvedValue({ wasAcknowledged: true, insertedIds: ['x'] })
    const collection = useMongocampCollection('test_orders')
    await collection.insert({ customer: 'c', createdAt: new Date('2026-01-02T03:04:05Z') })
    expect(documentApi.insert).toHaveBeenCalledWith({ collectionName: 'test_orders', requestBody: { customer: 'c', createdAt: { $date: '2026-01-02T03:04:05Z' } } })
    await collection.update(id, { qty: 3 })
    expect(documentApi.updateDocumentPartial).toHaveBeenCalledWith({ collectionName: 'test_orders', documentId: id.toHexString(), requestBody: { qty: 3 } })
    await collection.replace('abc', { _id: id, customer: 'd', createdAt: new Date(0) })
    expect(documentApi.update).toHaveBeenCalledWith({ collectionName: 'test_orders', documentId: 'abc', requestBody: { _id: { $oid: id.toHexString() }, customer: 'd', createdAt: { $date: '1970-01-01T00:00:00Z' } } })
    await collection.remove(id)
    expect(documentApi._delete).toHaveBeenCalledWith({ collectionName: 'test_orders', documentId: id.toHexString() })
  })

  it('throws an Error with status and the issues of a document that is not valid', async () => {
    const issues = [{ path: 'qty', message: 'Too small' }]
    documentApi.insert.mockRejectedValue(errorResponse(400, { code: 4010, msg: 'the document does not match the schema of the collection test_orders', additionalInfo: '', issues }))
    const error = await useMongocampCollection('test_orders').insert({ customer: 'c', createdAt: new Date(), qty: 0 }).catch(caught => caught)
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ status: 400, message: 'the document does not match the schema of the collection test_orders', issues })
  })

  it('keeps the pages as reactive state', async () => {
    documentApi.listDocumentsRaw.mockResolvedValue({ raw: new Response('[]', { headers: { 'x-pagination-count-rows': '30' } }), value: async () => [wire] })
    const pages = useMongocampCollection('test_orders').paginated({ rowsPerPage: 10 })
    await pages.nextPage()
    expect(documentApi.listDocumentsRaw).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, rowsPerPage: 10 }))
    expect(pages.documents.value[0]!.createdAt).toBeInstanceOf(Date)
    expect([pages.page.value, pages.countRows.value, pages.pending.value, pages.error.value]).toEqual([2, 30, false, null])
    documentApi.listDocumentsRaw.mockRejectedValueOnce(errorResponse(403, { code: 4031, msg: 'no grant', additionalInfo: '' }))
    await pages.load()
    expect(pages.error.value).toMatchObject({ status: 403, message: 'no grant' })
  })
})

describe('history', () => {
  it('decodes the audit records of a document, before and after typed as the document', async () => {
    documentApi.getDocumentHistory.mockResolvedValue([
      { operation: 'update', user: 'eve', at: { $date: '2026-06-06T00:00:00Z' }, documentId: { $oid: id.toHexString() }, before: wire, after: { ...wire, qty: 3 } },
    ])
    const history = await useMongocampCollection('test_orders').history(id, { rowsPerPage: 5 })
    expect(documentApi.getDocumentHistory).toHaveBeenCalledWith({ collectionName: 'test_orders', documentId: id.toHexString(), page: 1, rowsPerPage: 5 })
    expect(history[0]!.at).toEqual(new Date('2026-06-06T00:00:00Z'))
    expect(history[0]!.after!.createdAt).toBeInstanceOf(Date)
    expect(history[0]!.after!.qty).toBe(3)
    expectTypeOf(history[0]!.before).toEqualTypeOf<TestOrder | undefined>()
  })
})

describe('types of the collection composables', () => {
  it('types a declared collection by its name, the inputs by the input map', () => {
    const orders = useMongocampCollection('test_orders')
    expectTypeOf(orders.find).returns.resolves.toEqualTypeOf<TestOrder[]>()
    expectTypeOf(orders.findById).returns.resolves.toEqualTypeOf<TestOrder | null>()
    expectTypeOf(orders.insert).parameter(0).toEqualTypeOf<Omit<TestOrder, 'qty'> & { qty?: number }>()
    expectTypeOf(orders.update).parameter(1).toEqualTypeOf<Partial<TestOrder>>()
    expectTypeOf(orders.paginated().documents).toEqualTypeOf<Ref<TestOrder[]>>()
  })

  it('types another collection by the given type, or as plain records', () => {
    interface Note { text: string }
    expectTypeOf(useMongocampCollection<Note>('notes').find).returns.resolves.toEqualTypeOf<Note[]>()
    expectTypeOf(useMongocampCollection('anything').find).returns.resolves.toEqualTypeOf<Record<string, unknown>[]>()
  })

  it('keeps the return types of the composables of 2.2', () => {
    expectTypeOf(usePaginatedFind('x').documents).toEqualTypeOf<Ref<Array<{ [key: string]: string }>>>()
    expectTypeOf(useMongocampApiCollection('x').insert).parameter(0).toEqualTypeOf<Record<string, unknown>>()
  })
})
