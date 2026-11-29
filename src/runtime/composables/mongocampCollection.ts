import type { Ref } from 'vue'
import { ref } from 'vue'
import type { DeleteResponse, InsertResponse, UpdateResponse } from '../api'
import { ResponseError } from '../api'
import type { MongocampCollectionName, MongocampDocument, MongocampDocumentInput } from '../types/collections'
import { documentId, fromExtendedJson, toExtendedJson } from '../utils/extendedJson'
import type { MongocampError } from '../utils/toMongocampError'
import { toMongocampError } from '../utils/toMongocampError'
import { useMongocampApi } from './mongocampApi'
import { useRuntimeConfig } from '#app'

/**
 * The documents of one collection with their types (2.3.0): `useMongocampCollection('orders')` for a declared collection
 * (`server/mongocamp/orders.ts`, typed by its schema), `useMongocampCollection<Order>('orders')` for any other. The documents are decoded
 * from Extended JSON (`ObjectId`, `Date`, `Decimal128`, ... as values) and encoded for the requests; a failed request throws a
 * `MongocampRequestError` with status, message and, for a document that is not valid, the `issues` of its fields.
 */

/** An error of a request: an `Error` with the status and the fields of the error response (`issues` for documents that are not valid). */
export type MongocampRequestError = Error & MongocampError

export interface CollectionFindOptions {
  /** A Lucene filter (`status:open AND qty:[1 TO 5]`). */
  filter?: string
  /** Fields to sort by, `-name` for descending. */
  sort?: string[]
  /** Fields to read. */
  projection?: string[]
  page?: number
  rowsPerPage?: number
  /** Wildcards of the filter ignore the case. */
  filterCaseInsensitive?: boolean
}

export interface CollectionPage<T> {
  documents: T[]
  page: number
  rowsPerPage: number
  /** The number of matching documents and pages, from the pagination headers (absent when the server does not count). */
  countRows?: number
  countPages?: number
}

/** One change of a document from the audit records (collections declared with `audit`, 2.4.0); before and after decoded and typed. */
export interface AuditEntry<T> {
  operation: 'insert' | 'replace' | 'update' | 'delete' | 'softDelete' | 'restore'
  user: string
  at: Date
  documentId?: unknown
  before?: T
  after?: T
}

/** The id of a document: the text of the path, an `ObjectId` or a document with `_id`. */
export type DocumentIdentity = string | number | { toHexString: () => string } | { _id: unknown }

export interface TypedCollection<T, I = T> {
  readonly name: string
  find: (options?: CollectionFindOptions) => Promise<T[]>
  findPage: (options?: CollectionFindOptions) => Promise<CollectionPage<T>>
  /** The document, `null` when there is none with the id. */
  findById: (id: DocumentIdentity) => Promise<T | null>
  insert: (document: I) => Promise<InsertResponse>
  insertMany: (documents: I[]) => Promise<InsertResponse>
  /** Replaces the whole document. */
  replace: (id: DocumentIdentity, document: I) => Promise<UpdateResponse>
  /** Changes the given fields (`$set`). */
  update: (id: DocumentIdentity, changes: Partial<T>) => Promise<UpdateResponse>
  remove: (id: DocumentIdentity) => Promise<DeleteResponse>
  /** The pages of a find as reactive state. */
  paginated: (options?: Omit<CollectionFindOptions, 'page'>) => PaginatedCollection<T>
  /** The changes of a document, newest first (collections declared with `audit`). */
  history: (id: DocumentIdentity, options?: { page?: number, rowsPerPage?: number }) => Promise<AuditEntry<T>[]>
}

export interface PaginatedCollection<T> {
  documents: Ref<T[]>
  page: Ref<number>
  rowsPerPage: Ref<number>
  countRows: Ref<number | undefined>
  countPages: Ref<number | undefined>
  pending: Ref<boolean>
  error: Ref<MongocampRequestError | null>
  load: () => Promise<void>
  goToPage: (page: number) => Promise<void>
  nextPage: () => Promise<void>
  previousPage: () => Promise<void>
}

async function requestError(error: unknown): Promise<MongocampRequestError> {
  const described = await toMongocampError(error)
  return Object.assign(new Error(described.message, { cause: error }), described)
}

function headerNumber(headers: Headers, name: string): number | undefined {
  const value = headers.get(name)
  const number = value === null || value.trim() === '' ? Number.NaN : Number(value)
  return Number.isFinite(number) ? number : undefined
}

export function useMongocampCollection<N extends MongocampCollectionName>(name: N): TypedCollection<MongocampDocument<N>, MongocampDocumentInput<N>>
export function useMongocampCollection<T extends object = Record<string, unknown>, I = T>(name: string): TypedCollection<T, I>
export function useMongocampCollection(name: string): TypedCollection<Record<string, unknown>> {
  const { documentApi } = useMongocampApi()
  const config = useRuntimeConfig()
  const defaultRows = (): number => config.public.mongocamp?.paginationSize

  /** Runs a request; its error becomes a `MongocampRequestError`. */
  const call = async <R>(request: () => Promise<R>): Promise<R> => {
    try {
      return await request()
    }
    catch (error) {
      throw await requestError(error)
    }
  }
  const decode = (documents: unknown[]) => documents.map(document => fromExtendedJson<Record<string, unknown>>(document))
  const listParameters = (options: CollectionFindOptions) => ({
    collectionName: name,
    filter: options.filter,
    sort: options.sort,
    projection: options.projection,
    page: options.page ?? 1,
    rowsPerPage: options.rowsPerPage ?? defaultRows(),
    filterCaseInsensitive: options.filterCaseInsensitive,
  })

  const findPage = (options: CollectionFindOptions = {}) => call(async () => {
    const parameters = listParameters(options)
    const response = await documentApi.listDocumentsRaw(parameters)
    const headers = response.raw.headers
    return {
      documents: decode(await response.value()),
      page: parameters.page,
      rowsPerPage: parameters.rowsPerPage,
      countRows: headerNumber(headers, 'x-pagination-count-rows'),
      countPages: headerNumber(headers, 'x-pagination-count-pages'),
    }
  })

  const collection: TypedCollection<Record<string, unknown>> = {
    name,
    find: options => call(async () => decode(await documentApi.listDocuments(listParameters(options ?? {})))),
    findPage,
    findById: async (id) => {
      try {
        return fromExtendedJson<Record<string, unknown>>(await documentApi.getDocument({ collectionName: name, documentId: documentId(id) }))
      }
      catch (error) {
        if (error instanceof ResponseError && error.response.status === 404) {
          return null
        }
        throw await requestError(error)
      }
    },
    insert: document => call(() => documentApi.insert({ collectionName: name, requestBody: toExtendedJson(document) })),
    insertMany: documents => call(() => documentApi.insertMany({ collectionName: name, requestBody: documents.map(document => toExtendedJson(document)) })),
    replace: (id, document) => call(() => documentApi.update({ collectionName: name, documentId: documentId(id), requestBody: toExtendedJson(document) })),
    update: (id, changes) => call(() => documentApi.updateDocumentPartial({ collectionName: name, documentId: documentId(id), requestBody: toExtendedJson(changes) })),
    remove: id => call(() => documentApi._delete({ collectionName: name, documentId: documentId(id) })),
    history: (id, options = {}) => call(async () => {
      const records = await documentApi.getDocumentHistory({ collectionName: name, documentId: documentId(id), page: options.page ?? 1, rowsPerPage: options.rowsPerPage ?? defaultRows() })
      return records.map(record => fromExtendedJson<AuditEntry<Record<string, unknown>>>(record))
    }),
    paginated: (options = {}) => {
      const state: PaginatedCollection<Record<string, unknown>> = {
        documents: ref([]),
        page: ref(1),
        rowsPerPage: ref(options.rowsPerPage ?? defaultRows()),
        countRows: ref(undefined),
        countPages: ref(undefined),
        pending: ref(false),
        error: ref(null),
        load: async () => {
          state.pending.value = true
          state.error.value = null
          try {
            const result = await findPage({ ...options, page: state.page.value, rowsPerPage: state.rowsPerPage.value })
            state.documents.value = result.documents
            state.countRows.value = result.countRows
            state.countPages.value = result.countPages
          }
          catch (error) {
            state.error.value = error as MongocampRequestError
          }
          finally {
            state.pending.value = false
          }
        },
        goToPage: (target) => {
          state.page.value = Math.max(1, target)
          return state.load()
        },
        nextPage: () => state.goToPage(state.page.value + 1),
        previousPage: () => state.goToPage(state.page.value - 1),
      }
      return state
    },
  }
  return collection
}
