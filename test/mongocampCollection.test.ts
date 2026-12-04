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

interface TestCustomer {
  _id: ObjectId
  name: string
}

declare global {
  interface MongocampCollections {
    test_orders: TestOrder
    test_customers: TestCustomer
    test_invoices: { _id: ObjectId, customerId: ObjectId, tagIds?: ObjectId[], total: number }
  }
  interface MongocampCollectionRefs {
    test_invoices: { customerId: 'test_customers', tagIds: 'test_tags' }
  }
  interface MongocampCollectionInputs {
    test_orders: Omit<TestOrder, 'qty'> & { qty?: number }
  }
}

const documentApi = {
  listDocuments: vi.fn(),
  listDocumentsRaw: vi.fn(),
  searchDocuments: vi.fn(),
  searchDocumentsRaw: vi.fn(),
  getDocument: vi.fn(),
  insert: vi.fn(),
  insertMany: vi.fn(),
  update: vi.fn(),
  updateDocumentPartial: vi.fn(),
  _delete: vi.fn(),
  getDocumentHistory: vi.fn(),
  restoreDocument: vi.fn(),
}

// the Nuxt app of the composables: one per test by default, replaced to simulate another request (another user on the server)
let nuxtApp: object = {}
vi.mock('#app', () => ({
  useRuntimeConfig: () => ({ public: { mongocamp: { paginationSize: 25 } } }),
  useNuxtApp: () => nuxtApp,
}))

const collectionApi = { getCollectionDeclaration: vi.fn() }

vi.mock('../src/runtime/composables/mongocampApi', () => ({
  useMongocampApi: () => ({ documentApi, collectionApi }),
}))
vi.mock('../src/runtime/composables/mongocampUrl', () => ({ useMongocampUrl: () => 'http://api.local' }))
vi.mock('../src/runtime/composables/mongocampStorage', async () => {
  const { ref } = await import('vue')
  const session = ref({ token: 'tok', profile: { user: 'ann', isAdmin: false } })
  return { useMongocampStorage: () => session }
})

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
  nuxtApp = {}
  Object.values(documentApi).forEach(fn => fn.mockReset())
  collectionApi.getCollectionDeclaration.mockReset()
  // test_orders is not declared on the server of these tests (the behaviours have their own tests below)
  collectionApi.getCollectionDeclaration.mockRejectedValue(errorResponse(404, { code: -1, msg: 'not declared', additionalInfo: '' }))
})

describe('useMongocampCollection', () => {
  it('sends a long filter in the body of a search (3.0.0)', async () => {
    documentApi.searchDocuments.mockResolvedValue([wire])
    const filter = `customer:(${Array.from({ length: 400 }, (_, index) => `c${index}`).join(' OR ')})`
    const documents = await useMongocampCollection('test_orders').find({ filter, sort: ['-qty'], rowsPerPage: 10 })
    expect(documentApi.listDocuments).not.toHaveBeenCalled()
    expect(documentApi.searchDocuments).toHaveBeenCalledWith(expect.objectContaining({ collectionName: 'test_orders', searchRequest: { filter, sort: ['-qty'] }, rowsPerPage: 10, page: 1 }))
    expect(documents[0]!._id).toBeInstanceOf(ObjectId)
  })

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
      { id: { $oid: '0123456789abcdef01234567' }, operation: 'update', user: 'eve', actedBy: 'admin', at: { $date: '2026-06-06T00:00:00Z' }, documentId: { $oid: id.toHexString() }, before: wire, after: { ...wire, qty: 3 } },
    ])
    const history = await useMongocampCollection('test_orders').history(id, { rowsPerPage: 5 })
    expect(documentApi.getDocumentHistory).toHaveBeenCalledWith({ collectionName: 'test_orders', documentId: id.toHexString(), page: 1, rowsPerPage: 5 })
    expect(history[0]!.at).toEqual(new Date('2026-06-06T00:00:00Z'))
    // 3.1.2: the id of the record as hex string, ready for restoreVersion
    expect(history[0]!.id).toBe('0123456789abcdef01234567')
    expect(history[0]!.actedBy).toBe('admin')
    expect(history[0]!.after!.createdAt).toBeInstanceOf(Date)
    expect(history[0]!.after!.qty).toBe(3)
    expectTypeOf(history[0]!.before).toEqualTypeOf<TestOrder | undefined>()
  })
})

describe('behaviours on the client', () => {
  const declared = {
    name: 'behaving_notes',
    database: 'main',
    validation: 'error',
    systemFields: ['metaData.created', 'metaData.updated', 'metaData.createdBy', '_v', 'deletedAt'],
    protectedFields: ['public'],
    timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy' },
    owner: { field: 'metaData.createdBy', read: 'own' },
    softDelete: { field: 'deletedAt' },
    versioned: { mode: 'counter', field: '_v', required: false },
  }
  const stored = { _id: id, text: 'a', public: true, _v: 3, metaData: { created: new Date(0), createdBy: 'ann', tags: ['x'] } }

  it('leaves out system and protected fields and sends the version of the document that was read', async () => {
    collectionApi.getCollectionDeclaration.mockResolvedValue(declared)
    const notes = useMongocampCollection('behaving_notes')
    await notes.insert(stored as never)
    expect(documentApi.insert).toHaveBeenCalledWith({ collectionName: 'behaving_notes', requestBody: { _id: { $oid: id.toHexString() }, text: 'a', metaData: { tags: ['x'] } } })
    await notes.update(stored as never, { text: 'b' } as never)
    expect(documentApi.updateDocumentPartial).toHaveBeenLastCalledWith({ collectionName: 'behaving_notes', documentId: id.toHexString(), requestBody: { text: 'b', _v: 3 } })
    // only an id: no version, last write wins
    await notes.update(id, { text: 'c' } as never)
    expect(documentApi.updateDocumentPartial).toHaveBeenLastCalledWith({ collectionName: 'behaving_notes', documentId: id.toHexString(), requestBody: { text: 'c' } })
    await notes.replace(stored as never, { text: 'd', public: false } as never)
    expect(documentApi.update).toHaveBeenLastCalledWith({ collectionName: 'behaving_notes', documentId: id.toHexString(), requestBody: { text: 'd', _v: 3 } })
    expect(collectionApi.getCollectionDeclaration).toHaveBeenCalledTimes(1)
  })

  it('throws a conflict with the stored document, and retries once on it when asked', async () => {
    // the declaration of each test's app (2.5.0: no longer kept from the test before)
    collectionApi.getCollectionDeclaration.mockResolvedValue(declared)
    const newer = { ...wire, _v: 4, customer: 'other' }
    const conflict = () => errorResponse(409, { code: 4092, msg: 'the document was changed in the meantime', additionalInfo: '', current: newer })
    documentApi.updateDocumentPartial.mockRejectedValueOnce(conflict())
    const notes = useMongocampCollection('behaving_notes')
    const error = await notes.update(stored as never, { text: 'e' } as never).catch(caught => caught)
    expect(error).toMatchObject({ status: 409, isConflict: true, current: { customer: 'other', _v: 4 } })
    expect(error.current.createdAt).toBeInstanceOf(Date)
    documentApi.updateDocumentPartial.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({ wasAcknowledged: true })
    await notes.update(stored as never, { text: 'e' } as never, { retryOnConflict: true })
    expect(documentApi.updateDocumentPartial).toHaveBeenLastCalledWith({ collectionName: 'behaving_notes', documentId: id.toHexString(), requestBody: { text: 'e', _v: 4 } })
  })

  it('restores, lists with deleted documents and tells whether a document is mine', async () => {
    // the declaration of each test's app (2.5.0: no longer kept from the test before)
    collectionApi.getCollectionDeclaration.mockResolvedValue(declared)
    const notes = useMongocampCollection('behaving_notes')
    await notes.restore(id)
    expect(documentApi.restoreDocument).toHaveBeenCalledWith({ collectionName: 'behaving_notes', documentId: id.toHexString() })
    documentApi.listDocuments.mockResolvedValue([])
    await notes.find({ withDeleted: true })
    expect(documentApi.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ withDeleted: true }))
    // isMine is synchronous: false until the declaration is loaded (the first call starts the load), reactive after
    await vi.waitFor(() => expect(notes.isMine(stored as never)).toBe(true))
    expect(notes.isMine({ ...stored, metaData: { createdBy: 'bob' } } as never)).toBe(false)
    expect(notes.isMine(null)).toBe(false)
  })
})

describe('state per Nuxt app (2.5.0)', () => {
  const declared = { name: 'scoped_notes', database: 'main', validation: 'error', systemFields: ['_v'], protectedFields: ['secret'] }
  const sentBody = () => documentApi.insert.mock.lastCall?.[0]?.requestBody

  it('keeps the declaration of one app (one request on the server) away from another', async () => {
    // request of a user without the grant to read the declaration: 403
    nuxtApp = {}
    collectionApi.getCollectionDeclaration.mockRejectedValueOnce(errorResponse(403, { code: 4011, msg: 'no grant', additionalInfo: '' }))
    await useMongocampCollection('scoped_notes').insert({ text: 'a', secret: 1 } as never)
    expect(sentBody()).toEqual({ text: 'a', secret: 1 })
    // request of another user: its own lookup, the failure of the first is not kept for it
    nuxtApp = {}
    collectionApi.getCollectionDeclaration.mockResolvedValueOnce(declared)
    await useMongocampCollection('scoped_notes').insert({ text: 'b', secret: 1 } as never)
    expect(sentBody()).toEqual({ text: 'b' })
    expect(collectionApi.getCollectionDeclaration).toHaveBeenCalledTimes(2)
  })

  it('asks again after a failed lookup, keeps a 404 and a found declaration', async () => {
    collectionApi.getCollectionDeclaration
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(declared)
    const notes = useMongocampCollection('scoped_notes')
    await notes.insert({ text: 'a', secret: 1 } as never)
    await notes.insert({ text: 'b', secret: 1 } as never)
    expect(sentBody()).toEqual({ text: 'b' })
    await notes.insert({ text: 'c', secret: 1 } as never)
    expect(collectionApi.getCollectionDeclaration).toHaveBeenCalledTimes(2)
    // not declared (404, the default of the mock): asked once per app
    const plain = useMongocampCollection('plain_notes')
    await plain.insert({ a: 1 } as never)
    await plain.insert({ a: 2 } as never)
    expect(collectionApi.getCollectionDeclaration).toHaveBeenCalledTimes(3)
  })

  it('shows the answer of the latest load of a page, not a slower earlier one', async () => {
    let answerFirst: (value: unknown) => void = () => {}
    const page = (documents: unknown[]) => ({ raw: new Response('[]'), value: async () => documents })
    documentApi.listDocumentsRaw
      .mockImplementationOnce(() => new Promise((resolve) => {
        answerFirst = resolve
      }))
      .mockResolvedValueOnce(page([{ n: 2 }]))
    const pages = useMongocampCollection('paged').paginated()
    const first = pages.load()
    await pages.nextPage()
    answerFirst(page([{ n: 1 }]))
    await first
    expect(pages.documents.value).toEqual([{ n: 2 }])
    expect(pages.pending.value).toBe(false)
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
    // find is overloaded (2.4.0, expand): the type of a call
    expectTypeOf(() => useMongocampCollection<Note>('notes').find()).returns.resolves.toEqualTypeOf<Note[]>()
    expectTypeOf(() => useMongocampCollection('anything').find()).returns.resolves.toEqualTypeOf<Record<string, unknown>[]>()
  })

  it('keeps the return types of the composables of 2.2', () => {
    expectTypeOf(usePaginatedFind('x').documents).toEqualTypeOf<Ref<Array<{ [key: string]: string }>>>()
    expectTypeOf(useMongocampApiCollection('x').insert).parameter(0).toEqualTypeOf<Record<string, unknown>>()
  })
})

describe('expand (2.4.0)', () => {
  const declared = { name: 'test_invoices', database: 'main', validation: 'warn', systemFields: [], protectedFields: [], indexes: [], refs: [{ field: 'customerId', collection: 'test_customers', many: false }, { field: 'tagIds', collection: 'test_tags', many: true }] }
  const customerId = new ObjectId()
  const tagId = new ObjectId()
  const expandedWire = { _id: { $oid: id.toHexString() }, total: 5, customerId: { _id: { $oid: customerId.toHexString() }, name: 'Ada' }, tagIds: [{ _id: { $oid: tagId.toHexString() }, label: 'red' }] }

  it('passes expand to the list and the get, and decodes the expanded documents', async () => {
    documentApi.listDocuments.mockResolvedValue([expandedWire])
    const invoices = useMongocampCollection('test_invoices')
    const [invoice] = await invoices.find({ expand: ['customerId', 'tagIds'] })
    expect(documentApi.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ expand: ['customerId', 'tagIds'] }))
    expect(invoice!.customerId!._id.equals(customerId)).toBe(true)
    documentApi.getDocument.mockResolvedValue(expandedWire)
    await invoices.findById(id, { expand: ['customerId'] })
    expect(documentApi.getDocument).toHaveBeenCalledWith({ collectionName: 'test_invoices', documentId: id.toHexString(), expand: ['customerId'] })
    // without expand: no parameter
    await invoices.find()
    expect(documentApi.listDocuments).toHaveBeenLastCalledWith(expect.not.objectContaining({ expand: expect.anything() }))
  })

  it('writes expanded references back as their ids, and refuses a replace that could lose one', async () => {
    collectionApi.getCollectionDeclaration.mockResolvedValue(declared)
    documentApi.listDocuments.mockResolvedValue([expandedWire])
    const invoices = useMongocampCollection('test_invoices')
    const [invoice] = await invoices.find({ expand: ['customerId'] })
    await invoices.update(invoice!, { customerId: invoice!.customerId, total: 6 } as never)
    expect(documentApi.updateDocumentPartial).toHaveBeenLastCalledWith({ collectionName: 'test_invoices', documentId: id.toHexString(), requestBody: { customerId: { $oid: customerId.toHexString() }, total: 6 } })
    const { tagIds: _tags, ...withoutTags } = invoice!
    await invoices.replace(invoice!, withoutTags as never)
    expect(documentApi.update).toHaveBeenLastCalledWith(expect.objectContaining({ requestBody: { _id: { $oid: id.toHexString() }, total: 5, customerId: { $oid: customerId.toHexString() } } }))
    // an array or a null reference may miss what the reader cannot read
    const [withArray] = await invoices.find({ expand: ['tagIds'] })
    await expect(invoices.replace(withArray!, { ...withArray! } as never)).rejects.toThrow(/tagIds was read with expand/)
  })

  it('types the expanded documents', () => {
    const invoices = useMongocampCollection('test_invoices')
    type Find = typeof invoices.find
    expectTypeOf<Awaited<ReturnType<typeof invoices.findById<'customerId'>>>>().toEqualTypeOf<{ _id: ObjectId, customerId: TestCustomer | null, tagIds?: ObjectId[], total: number } | null>()
    expectTypeOf<ReturnType<Find>>().not.toBeAny()
    expectTypeOf(() => invoices.find({ filter: 'total:5' })).returns.resolves.items.toHaveProperty('customerId').toEqualTypeOf<ObjectId>()
    expectTypeOf(() => invoices.find({ expand: ['customerId', 'tagIds'] })).returns.resolves.items.toHaveProperty('tagIds').toEqualTypeOf<Record<string, unknown>[] | undefined>()
    // only declared references
    // @ts-expect-error total is no reference
    void (() => invoices.find({ expand: ['total'] }))
  })
})
