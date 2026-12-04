import type { BatchResponse, InsertResponse, UpdateResponse, DeleteResponse } from '../../../src/runtime/api'
import { Configuration } from '../../../src/runtime/api'
import { createMongocampApis } from '../../../src/runtime/utils/createMongocampApis'
import { documentId, fromExtendedJson, toExtendedJson } from '../../../src/runtime/utils/extendedJson'
import { createAuthFlows } from '../../../src/runtime/utils/authFlows'
import type { LinkLogin } from '../../../src/runtime/utils/authFlows'
import { createSseParser } from '../../../src/runtime/utils/sse'
import { MongocampRequestError } from '../../../src/runtime/utils/requestError'

/**
 * `@sfxcode/mongocamp-client` (2.10.0): a MongoCamp server from any JavaScript app without Nuxt — Node scripts, Vue or React apps, other
 * frameworks. The generated API of the module and a small typed layer over it; documents come decoded (`ObjectId`, `Date`) and are sent as
 * Extended JSON.
 *
 *   interface Collections { orders: Order, customers: Customer }   // e.g. InferDocument<typeof orders> of the declarations
 *   const client = createMongocampClient<Collections>({ url: 'https://api.example.com' })
 *   await client.login('ann', 'secret')
 *   const open = await client.collection('orders').find({ filter: 'status:open', expand: ['customerId'] })
 *   const stop = client.collection('orders').watch({ onEvent: event => console.log(event) })
 */

export { Configuration } from '../../../src/runtime/api'
export * from '../../../src/runtime/api/models/index'
export { addMongocampMiddleware, createMongocampApis } from '../../../src/runtime/utils/createMongocampApis'
export type { MongocampApis } from '../../../src/runtime/utils/createMongocampApis'
export { documentId, fromExtendedJson, toExtendedJson } from '../../../src/runtime/utils/extendedJson'
export type { MongocampError } from '../../../src/runtime/utils/toMongocampError'
export { isMongocampError, MongocampRequestError } from '../../../src/runtime/utils/requestError'
export type { AuthFlows, LinkLogin, RegisterInput } from '../../../src/runtime/utils/authFlows'

export interface MongocampClientOptions {
  /** The root of the API (`https://host/api/mongocamp-server` for an embedded server, the server root for a standalone one). */
  url: string
  /** A bearer token, or a function answering the current one; `login` sets it. */
  token?: string | (() => string | undefined)
  /** An api key (header `X-AUTH-APIKEY`) instead of a token. */
  apiKey?: string
  /** Another `fetch` (tests, proxies). */
  fetch?: typeof fetch
}

export interface ClientFindOptions {
  /** A Lucene filter (`status:open AND qty:[1 TO 5]`). */
  filter?: string
  sort?: string[]
  projection?: string[]
  page?: number
  rowsPerPage?: number
  /** References to expand, also through references (`customerId.companyId`). */
  expand?: readonly string[]
  /** Full-text search (collections declared with `search`). */
  q?: string
}

export interface LiveEvent<T> {
  event: 'upsert' | 'remove' | 'reset' | 'refresh'
  id?: unknown
  document?: T
}

export interface ClientCollection<T> {
  readonly name: string
  find: (options?: ClientFindOptions) => Promise<T[]>
  /** The document, `null` when there is none with the id (or it is not in your scope). */
  findById: (id: unknown, options?: { expand?: readonly string[] }) => Promise<T | null>
  insert: (document: Partial<T>) => Promise<InsertResponse>
  /** Sets the given fields. */
  update: (id: unknown, changes: Partial<T>) => Promise<UpdateResponse>
  replace: (id: unknown, document: Partial<T>) => Promise<UpdateResponse>
  remove: (id: unknown) => Promise<DeleteResponse>
  /** Runs a declared view of the collection. */
  view: <R = Record<string, unknown>>(name: string, params?: Record<string, unknown>, options?: { page?: number, rowsPerPage?: number }) => Promise<R[]>
  /** Live updates (needs a replica set); the returned function stops them. */
  watch: (options: { filter?: string, expand?: readonly string[], followRefs?: boolean, onEvent: (event: LiveEvent<T>) => void, onError?: (error: unknown) => void }) => () => void
}

export type ClientBatchOperation
  = | { op: 'insert', collection: string, document: Record<string, unknown> }
    | { op: 'replace' | 'update', collection: string, id: unknown, document: Record<string, unknown> }
    | { op: 'delete', collection: string, id: unknown }

/**
 * An error of a request: status, message, code, the issues of a document that is not valid. 3.0.0: the `MongocampRequestError` of the
 * module (a `ResponseError` of the generated client; `current` of a version conflict decoded), the same type as in a Nuxt app.
 */
export type MongocampClientError = MongocampRequestError

function clientError(error: unknown): Promise<MongocampClientError> {
  return MongocampRequestError.from(error)
}

async function call<R>(request: () => Promise<R>): Promise<R> {
  try {
    return await request()
  }
  catch (error) {
    throw await clientError(error)
  }
}

export function createMongocampClient<Collections extends object = Record<string, Record<string, unknown>>>(options: MongocampClientOptions) {
  let token = typeof options.token === 'string' ? options.token : undefined
  const currentToken = () => (typeof options.token === 'function' ? options.token() : token)
  const fetchApi = options.fetch ?? globalThis.fetch.bind(globalThis)
  const basePath = options.url.replace(/\/$/, '')
  const configuration = new Configuration({
    basePath,
    fetchApi,
    accessToken: () => currentToken() ?? '',
    ...(options.apiKey !== undefined ? { apiKey: () => options.apiKey! } : {}),
  })
  const apis = createMongocampApis(configuration)
  const flows = createAuthFlows(apis.authApi)
  const decode = <T>(documents: unknown[]) => documents.map(document => fromExtendedJson<T>(document))
  const authHeaders = (): Record<string, string> => {
    const current = currentToken()
    return current ? { authorization: `Bearer ${current}` } : options.apiKey !== undefined ? { 'x-auth-apikey': options.apiKey } : {}
  }

  function collection<N extends keyof Collections & string>(name: N): ClientCollection<Collections[N]>
  function collection<T = Record<string, unknown>>(name: string): ClientCollection<T>
  function collection(name: string): ClientCollection<Record<string, unknown>> {
    const { documentApi, collectionApi } = apis
    return {
      name,
      find: (find = {}) => call(async () => decode(await documentApi.listDocuments({
        collectionName: name,
        filter: find.filter,
        sort: find.sort,
        projection: find.projection,
        page: find.page ?? 1,
        rowsPerPage: find.rowsPerPage ?? 100,
        ...(find.expand !== undefined && find.expand.length > 0 ? { expand: [...find.expand] } : {}),
        ...(find.q !== undefined ? { q: find.q } : {}),
      }))),
      findById: async (id, read = {}) => {
        try {
          return fromExtendedJson(await documentApi.getDocument({ collectionName: name, documentId: documentId(id), ...(read.expand !== undefined ? { expand: [...read.expand] } : {}) }))
        }
        catch (error) {
          const failure = await clientError(error)
          if (failure.status === 404) {
            return null
          }
          throw failure
        }
      },
      insert: document => call(() => documentApi.insert({ collectionName: name, requestBody: toExtendedJson(document) })),
      update: (id, changes) => call(() => documentApi.updateDocumentPartial({ collectionName: name, documentId: documentId(id), requestBody: toExtendedJson(changes) })),
      replace: (id, document) => call(() => documentApi.update({ collectionName: name, documentId: documentId(id), requestBody: toExtendedJson(document) })),
      remove: id => call(() => documentApi._delete({ collectionName: name, documentId: documentId(id) })),
      view: <R>(viewName: string, params?: Record<string, unknown>, page: { page?: number, rowsPerPage?: number } = {}) => call(async () => decode<R>(await collectionApi.runView({
        collectionName: name,
        viewName,
        viewRequest: params === undefined ? {} : { params: toExtendedJson(params) },
        page: page.page ?? 1,
        rowsPerPage: page.rowsPerPage ?? 100,
      }))),
      watch: (watch) => {
        const abort = new AbortController()
        const query = new URLSearchParams()
        if (watch.filter !== undefined) {
          query.set('filter', watch.filter)
        }
        for (const field of watch.expand ?? []) {
          query.append('expand', field)
        }
        if (watch.followRefs === true) {
          query.set('followRefs', 'true')
        }
        const parse = createSseParser((event) => {
          const data = event.data === '' ? {} : JSON.parse(event.data) as { id?: unknown, document?: unknown }
          watch.onEvent({
            event: event.event as LiveEvent<Record<string, unknown>>['event'],
            ...(data.id !== undefined ? { id: fromExtendedJson({ _id: data.id })._id } : {}),
            ...(data.document !== undefined ? { document: fromExtendedJson(data.document) } : {}),
          })
        })
        void (async () => {
          const response = await fetchApi(`${basePath}/mongodb/collections/${encodeURIComponent(name)}/documents/watch?${query}`, { headers: { accept: 'text/event-stream', ...authHeaders() }, signal: abort.signal })
          if (!response.ok || response.body === null) {
            throw Object.assign(new Error(`live updates answered ${response.status}`), { status: response.status })
          }
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
          for (;;) {
            const { value, done } = await reader.read()
            if (done) {
              break
            }
            parse(value)
          }
        })().catch((error: unknown) => {
          if (!abort.signal.aborted) {
            watch.onError?.(error)
          }
        })
        return () => abort.abort()
      },
    }
  }

  return {
    apis,
    collection,
    /** Logs in; later requests use the token. */
    login: async (userId: string, password: string) => {
      const result = await call(() => apis.authApi.login({ login: { userId, password } }))
      token = result.authToken
      return result
    },
    /**
     * 3.0.0: the auth flows of the server (registration, verification, reset, login link, sessions; each only when the server switched
     * it on). A client without cookies gets the refresh token of a session with the header `x-mongocamp-refresh-token: body`.
     */
    auth: {
      ...flows,
      /** Logs in with a login link or its code; later requests use the token. */
      loginWithLink: async (link: LinkLogin) => {
        const result = await call(() => flows.loginWithLink(link))
        token = result.authToken
        return result
      },
    },
    /** Several writes in one request (atomic by default: a replica set). */
    batch: (operations: readonly ClientBatchOperation[], batch: { atomic?: boolean } = {}): Promise<BatchResponse> => call(() => apis.documentApi.batch({
      batchRequest: {
        atomic: batch.atomic ?? true,
        operations: operations.map(operation => ({
          op: operation.op,
          collection: operation.collection,
          ...('id' in operation ? { id: documentId(operation.id) } : {}),
          ...('document' in operation ? { document: toExtendedJson(operation.document) } : {}),
        })),
      },
    })),
  }
}

export type MongocampClient<Collections extends object = Record<string, Record<string, unknown>>> = ReturnType<typeof createMongocampClient<Collections>>
