import { ref } from 'vue'
import type { CollectionDeclaration } from '../api'
import { ResponseError } from '../api'
import type { MongocampCollectionName, MongocampDocument, MongocampDocumentInput, MongocampRefs, MongocampViews } from '../types/collections'
import { mongocampAppState } from '../utils/appState'
import { documentId, fromExtendedJson, toExtendedJson } from '../utils/extendedJson'
import { MongocampRequestError } from '../utils/requestError'
import { useMongocampApi } from './mongocampApi'
import { useMongocampStorage } from './mongocampStorage'
import { useMongocampUrl } from './mongocampUrl'
import { useRuntimeConfig } from '#app'
import type { AuditEntry, CollectionFindOptions, CollectionPage, DocumentIdentity, PaginatedCollection, TypedCollection, UpdateOptions } from '../types/collection'
import { ExpandedFields, markExpanded } from '../types/collection'

export { isMongocampError, MongocampRequestError } from '../utils/requestError'

/**
 * The documents of one collection with their types (2.3.0): `useMongocampCollection('orders')` for a declared collection
 * (`server/mongocamp/orders.ts`, typed by its schema), `useMongocampCollection<Order>('orders')` for any other. The documents are decoded
 * from Extended JSON (`ObjectId`, `Date`, `Decimal128`, ... as values) and encoded for the requests; a failed request throws a
 * `MongocampRequestError` with status, message and, for a document that is not valid, the `issues` of its fields.
 */

export type { CollectionFindOptions, ExpandingFindOptions, FindOptionsOf, Expanded, UpdateOptions, CollectionPage, AuditEntry, DocumentIdentity, ViewSignature, TypedCollection, PaginatedCollection } from '../types/collection'
export { ExpandedFields, markExpanded } from '../types/collection'

/** 3.0.0: longer Lucene filters are sent in a request body (`POST …/search`), URLs of proxies and servers end around 8 kB. */
const LongFilterLength = 2000

// 3.0.0: one error type for every call (utils/requestError.ts)
const requestError = (error: unknown): Promise<MongocampRequestError> => MongocampRequestError.from(error)

function getPath(document: unknown, path: string): unknown {
  let current = document
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object' || !(segment in current)) {
      return undefined
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

/** A copy without the given (dot) paths, nested objects copied on the way. */
function withoutPaths(document: unknown, paths: readonly string[]): Record<string, unknown> {
  const copy = { ...(document as Record<string, unknown>) }
  for (const path of paths) {
    const segments = path.split('.')
    let current: Record<string, unknown> = copy
    for (const segment of segments.slice(0, -1)) {
      const next = current[segment]
      if (next === null || typeof next !== 'object' || Array.isArray(next) || next instanceof Date) {
        current = {}
        break
      }
      current[segment] = { ...(next as Record<string, unknown>) }
      current = current[segment] as Record<string, unknown>
    }
    Reflect.deleteProperty(current, segments.at(-1)!)
  }
  return copy
}

/** Sets the value at a dot path (objects on the way are already copies, `withoutPaths`). */
function setPathOf(document: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split('.')
  let current = document
  for (const segment of segments.slice(0, -1)) {
    const next = current[segment]
    if (next === null || typeof next !== 'object') {
      return
    }
    current = next as Record<string, unknown>
  }
  current[segments.at(-1)!] = value
}

/** The id of an expanded reference (a document with `_id`), else the value as it is. */
function idOfReference(value: unknown): unknown {
  return isDocument(value) ? value._id : value
}

/** The id of a target for the path of a request; a plain object without `_id` is refused (it is no document that was read). */
function idOf(target: DocumentIdentity): string {
  const plain = target !== null && typeof target === 'object' && Object.getPrototypeOf(target) === Object.prototype
  const id = plain ? (target as { _id?: unknown })._id : target
  if (id === undefined || id === null) {
    throw Object.assign(new Error('the document has no _id'), { status: 400, isConflict: false })
  }
  return documentId(target)
}

/** 3.1.2: the id of an audit record as hex string (an ObjectId after `fromExtendedJson`, a string in plain JSON). */
function auditIdOf(id: unknown): string {
  return id !== null && typeof id === 'object' && typeof (id as { toHexString?: unknown }).toHexString === 'function'
    ? (id as { toHexString: () => string }).toHexString()
    : String(id ?? '')
}

/** Whether a target is a document that was read (with `_id`), not only an id. */
function isDocument(target: unknown): target is Record<string, unknown> {
  return target !== null && typeof target === 'object' && '_id' in target && typeof (target as { toHexString?: unknown }).toHexString !== 'function'
}

function headerNumber(headers: Headers, name: string): number | undefined {
  const value = headers.get(name)
  const number = value === null || value.trim() === '' ? Number.NaN : Number(value)
  return Number.isFinite(number) ? number : undefined
}

export function useMongocampCollection<N extends MongocampCollectionName>(name: N): TypedCollection<MongocampDocument<N>, MongocampDocumentInput<N>, MongocampRefs<N>, MongocampViews<N>>
export function useMongocampCollection<T extends object = Record<string, unknown>, I = T>(name: string): TypedCollection<T, I>
export function useMongocampCollection(name: string): TypedCollection<Record<string, unknown>, Record<string, unknown>, Record<string, string>> {
  const { documentApi, collectionApi } = useMongocampApi()
  const config = useRuntimeConfig()
  const session = useMongocampStorage()
  const defaultRows = (): number => config.public.mongocamp?.paginationSize

  // the behaviours of the collection, from the server, once per collection (version and owner fields, fields not to send)
  const declarationKey = `${useMongocampUrl()}|${name}`
  // 2.5.0: per Nuxt app (on the server: per request), never shared between users
  const { declarations } = mongocampAppState()
  const declaration = declarations.get(declarationKey) ?? ref<CollectionDeclaration | null | undefined>(undefined)
  declarations.set(declarationKey, declaration)
  let loading: Promise<CollectionDeclaration | null> | undefined
  const loadDeclaration = (): Promise<CollectionDeclaration | null> => {
    if (declaration.value !== undefined) {
      return Promise.resolve(declaration.value)
    }
    // not declared (404): kept, no behaviours. Not reachable or not allowed (403, network): no behaviours for this write, asked again for
    // the next one (2.5.0; before, the failure was kept for every later write)
    loading ??= Promise.resolve()
      .then(() => collectionApi.getCollectionDeclaration({ collectionName: name }))
      .then((loaded) => {
        declaration.value = loaded
        return loaded
      }, (error: unknown) => {
        if (error instanceof ResponseError && error.response.status === 404) {
          declaration.value = null
        }
        loading = undefined
        return null
      })
    return loading
  }
  /** A body without the fields the server writes and the protected fields; expanded references become their ids again (2.4.0). */
  const writable = async (document: unknown): Promise<Record<string, unknown>> => {
    const loaded = await loadDeclaration()
    if (loaded === null) {
      return { ...(document as Record<string, unknown>) }
    }
    const body = withoutPaths(document, [...loaded.systemFields, ...loaded.protectedFields])
    for (const reference of loaded.refs ?? []) {
      const value = getPath(body, reference.field)
      if (value !== null && typeof value === 'object') {
        setPathOf(body, reference.field, Array.isArray(value) ? value.map(idOfReference) : idOfReference(value))
      }
    }
    return body
  }
  /** A whole document read with `expand` cannot be sent back when a reference may have been left out (null, arrays). */
  const requireComplete = (document: unknown): void => {
    const fields = (document as Record<PropertyKey, unknown> | null)?.[ExpandedFields] as string[] | undefined
    const lossy = (fields ?? []).find(field => getPath(document, field) === null || Array.isArray(getPath(document, field)))
    if (lossy !== undefined) {
      throw Object.assign(new Error(`replace: ${lossy} was read with expand, references you cannot read are not in it; use update with the changed fields`), { status: 400, isConflict: false }) as MongocampRequestError
    }
  }
  /** The version of a document that was read, as body fields (dot path) of the next write; none without versioning. */
  const versionOf = async (target: DocumentIdentity): Promise<Record<string, unknown>> => {
    const loaded = await loadDeclaration()
    if (loaded?.versioned === undefined || !isDocument(target)) {
      return {}
    }
    const version = getPath(target, loaded.versioned.field)
    return version === undefined ? {} : { [loaded.versioned.field]: version }
  }
  /** Runs a write once more on the stored document when the version was outdated and the caller asked for it. */
  const withRetry = async <R>(target: DocumentIdentity, options: UpdateOptions | undefined, write: (target: DocumentIdentity) => Promise<R>): Promise<R> => {
    try {
      return await write(target)
    }
    catch (error) {
      const failure = error as MongocampRequestError
      if (options?.retryOnConflict === true && failure.isConflict && failure.current !== undefined) {
        return write(failure.current as DocumentIdentity)
      }
      throw error
    }
  }

  /** Runs a request; its error becomes a `MongocampRequestError`. */
  const call = async <R>(request: () => Promise<R>): Promise<R> => {
    try {
      return await request()
    }
    catch (error) {
      throw await requestError(error)
    }
  }
  const decode = (documents: unknown[], expand?: readonly string[]) => documents.map(document => markExpanded(fromExtendedJson<Record<string, unknown>>(document), expand))
  const listParameters = (options: CollectionFindOptions) => ({
    collectionName: name,
    filter: options.filter,
    sort: options.sort,
    projection: options.projection,
    page: options.page ?? 1,
    rowsPerPage: options.rowsPerPage ?? defaultRows(),
    filterCaseInsensitive: options.filterCaseInsensitive,
    ...(options.withDeleted ? { withDeleted: true } : {}),
    ...(options.drafts ? { drafts: true } : {}),
    ...(options.expand !== undefined && options.expand.length > 0 ? { expand: [...options.expand] } : {}),
    ...(options.q !== undefined && options.q.trim() !== '' ? { q: options.q } : {}),
  })

  /**
   * 3.0.0 (plan 12 phase 19): a filter too long for a URL goes in the body of `POST …/search` (same answer; the read scope sees the
   * operation `search` instead of `list`).
   */
  const isLong = (options: CollectionFindOptions) => (options.filter?.length ?? 0) > LongFilterLength
  const searchParameters = (options: CollectionFindOptions) => {
    const { filter, sort, projection, ...parameters } = listParameters(options)
    return { ...parameters, searchRequest: { ...(filter !== undefined ? { filter } : {}), ...(sort !== undefined ? { sort } : {}), ...(projection !== undefined ? { projection } : {}) } }
  }
  const readRaw = (options: CollectionFindOptions) => isLong(options) ? documentApi.searchDocumentsRaw(searchParameters(options)) : documentApi.listDocumentsRaw(listParameters(options))
  const read = (options: CollectionFindOptions) => isLong(options) ? documentApi.searchDocuments(searchParameters(options)) : documentApi.listDocuments(listParameters(options))

  const findPage = (options: CollectionFindOptions = {}) => call(async () => {
    const parameters = listParameters(options)
    const response = await readRaw(options)
    const headers = response.raw.headers
    return {
      documents: decode(await response.value(), options.expand),
      page: parameters.page,
      rowsPerPage: parameters.rowsPerPage,
      countRows: headerNumber(headers, 'x-pagination-count-rows'),
      countPages: headerNumber(headers, 'x-pagination-count-pages'),
    }
  })

  // the overloads of find, findPage, findById and paginated only type the result of expand: one implementation each
  type Untyped = TypedCollection<Record<string, unknown>, Record<string, unknown>, Record<string, string>>
  type Implementation = Omit<Untyped, 'find' | 'findPage' | 'findById' | 'paginated'> & {
    find: (options?: CollectionFindOptions) => Promise<Record<string, unknown>[]>
    findPage: (options?: CollectionFindOptions) => Promise<CollectionPage<Record<string, unknown>>>
    findById: (id: DocumentIdentity, options?: { expand?: readonly string[], drafts?: boolean }) => Promise<Record<string, unknown> | null>
    paginated: (options?: Omit<CollectionFindOptions, 'page'>) => PaginatedCollection<Record<string, unknown>>
  }
  const collection: Implementation = {
    name,
    find: (options?: CollectionFindOptions) => call(async () => decode(await read(options ?? {}), options?.expand)),
    findPage,
    findById: async (id: DocumentIdentity, options: { expand?: readonly string[], drafts?: boolean } = {}) => {
      const expand = options.expand !== undefined && options.expand.length > 0 ? { expand: [...options.expand] } : {}
      try {
        return markExpanded(fromExtendedJson<Record<string, unknown>>(await documentApi.getDocument({ collectionName: name, documentId: idOf(id), ...expand, ...(options.drafts ? { drafts: true } : {}) })), options.expand)
      }
      catch (error) {
        if (error instanceof ResponseError && error.response.status === 404) {
          return null
        }
        throw await requestError(error)
      }
    },
    insert: document => call(async () => documentApi.insert({ collectionName: name, requestBody: toExtendedJson(await writable(document)) })),
    insertMany: documents => call(async () => documentApi.insertMany({ collectionName: name, requestBody: await Promise.all(documents.map(async document => toExtendedJson(await writable(document)))) })),
    replace: (target, document, options) => withRetry(target, options, current => call(async () => (requireComplete(document), documentApi.update({
      collectionName: name,
      documentId: idOf(current),
      requestBody: toExtendedJson({ ...(await writable(document)), ...(await versionOf(current)) }),
    })))),
    update: (target, changes, options) => withRetry(target, options, current => call(async () => documentApi.updateDocumentPartial({
      collectionName: name,
      documentId: idOf(current),
      requestBody: toExtendedJson({ ...(await writable(changes)), ...(await versionOf(current)) }),
    }))),
    remove: id => call(() => documentApi._delete({ collectionName: name, documentId: idOf(id) })),
    restore: id => call(() => documentApi.restoreDocument({ collectionName: name, documentId: idOf(id) })),
    restoreVersion: (id, auditId, options = {}) => call(() => documentApi.restoreDocumentVersion({ collectionName: name, documentId: idOf(id), auditId, ...(options.state !== undefined ? { state: options.state } : {}) })),
    publish: id => call(() => documentApi.publishDocument({ collectionName: name, documentId: idOf(id) })),
    unpublish: id => call(() => documentApi.unpublishDocument({ collectionName: name, documentId: idOf(id) })),
    discardDraft: id => call(() => documentApi.discardDocumentDraft({ collectionName: name, documentId: idOf(id) })),
    isMine: (document) => {
      if (declaration.value === undefined) {
        void loadDeclaration()
        return false
      }
      const field = declaration.value?.owner?.field
      return field !== undefined && document !== null && document !== undefined && session.value.profile.user !== '' && getPath(document, field) === session.value.profile.user
    },
    view: (viewName, params, options = {}) => call(async () => {
      const documents = await collectionApi.runView({
        collectionName: name,
        viewName,
        viewRequest: params === undefined ? {} : { params: toExtendedJson(params as Record<string, unknown>) as Record<string, unknown> },
        page: options.page ?? 1,
        rowsPerPage: options.rowsPerPage ?? defaultRows(),
      })
      return documents.map(document => fromExtendedJson<Record<string, unknown>>(document))
    }),
    history: (id, options = {}) => call(async () => {
      const records = await documentApi.getDocumentHistory({ collectionName: name, documentId: idOf(id), page: options.page ?? 1, rowsPerPage: options.rowsPerPage ?? defaultRows() })
      // 3.1.2: the id of the record as hex string (the auditId of restoreVersion)
      return records.map((record) => {
        const entry = fromExtendedJson<Omit<AuditEntry<Record<string, unknown>>, 'id'> & { id?: unknown }>(record)
        return { ...entry, id: auditIdOf(entry.id) }
      })
    }),
    paginated: (options: Omit<CollectionFindOptions, 'page'> = {}) => {
      // 2.5.0: only the answer of the latest load is shown (a slow earlier page must not overwrite a later one)
      let latest = 0
      const state: PaginatedCollection<Record<string, unknown>> = {
        documents: ref([]),
        page: ref(1),
        rowsPerPage: ref(options.rowsPerPage ?? defaultRows()),
        countRows: ref(undefined),
        countPages: ref(undefined),
        pending: ref(false),
        error: ref(null),
        load: async () => {
          const request = ++latest
          state.pending.value = true
          state.error.value = null
          try {
            const result = await findPage({ ...options, page: state.page.value, rowsPerPage: state.rowsPerPage.value })
            if (request === latest) {
              state.documents.value = result.documents
              state.countRows.value = result.countRows
              state.countPages.value = result.countPages
            }
          }
          catch (error) {
            if (request === latest) {
              state.error.value = error as MongocampRequestError
            }
          }
          finally {
            if (request === latest) {
              state.pending.value = false
            }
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
  return collection as unknown as Untyped
}
