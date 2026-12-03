import type { Ref } from 'vue'
import { getCurrentInstance, getCurrentScope, onMounted, onScopeDispose, ref } from 'vue'
import type { MongocampCollectionName, MongocampDocument, MongocampExpandedDocument, MongocampExpandPath } from '../types/collections'
import { documentId, fromExtendedJson } from '../utils/extendedJson'
import { createSseParser } from '../utils/sse'
import type { CollectionFindOptions, MongocampRequestError } from './mongocampCollection'
import { markExpanded, useMongocampCollection } from './mongocampCollection'
import { useMongocampStorage } from './mongocampStorage'
import { useMongocampUrl } from './mongocampUrl'
import { useRuntimeConfig } from '#app'

/**
 * A live list in one line (2.3.0): `const { documents, status } = useMongocampLive('orders', { filter: 'status:open' })`. The documents
 * are loaded with the typed composable and kept in sync with the live updates of the server (Server-Sent Events on change streams):
 *
 * - mode `patch` (default without `sort` and `page`): an update changes the document in the list, a new one is added, a removed one goes;
 * - mode `refetch` (default with `sort` or `page`): every change loads the page again (debounced), so order and paging stay right;
 * - without a replica set the server answers 501: the list is loaded every `pollInterval` instead (`status: 'polling'`);
 * - a lost connection is opened again (backoff up to 30 s) and resumes after the last event it got.
 *
 * In a component it starts when it is mounted (in the browser) and stops when the component is unmounted.
 */

export type LiveStatus = 'idle' | 'connecting' | 'live' | 'polling' | 'stopped' | 'error'

export interface LiveOptions extends CollectionFindOptions {
  /** `patch` the list or `refetch` the page on a change; default `refetch` with `sort` or `page`, else `patch`. */
  mode?: 'patch' | 'refetch'
  /** Milliseconds between two loads without a replica set (default 5000). */
  pollInterval?: number
  /** Start in `onMounted` (component) or at once (default true); `false`: call `start()`. */
  immediate?: boolean
  /**
   * With `expand` (2.10.0): a change of a referenced document (the customer of an order) updates the documents that refer to it; many of
   * them reload the list. Needs a replica set; off by default.
   */
  followRefs?: boolean
}

export interface LiveState<T> {
  documents: Ref<T[]>
  status: Ref<LiveStatus>
  error: Ref<MongocampRequestError | Error | null>
  start: () => Promise<void>
  stop: () => void
  reload: () => Promise<void>
}

const MaxBackoff = 30_000
const RefetchDebounce = 200
let pollingExplained = false

export function useMongocampLive<N extends MongocampCollectionName, K extends MongocampExpandPath<N>>(name: N, options: Omit<LiveOptions, 'expand'> & { expand: readonly K[] }): LiveState<MongocampExpandedDocument<N, K>>
export function useMongocampLive<N extends MongocampCollectionName>(name: N, options?: LiveOptions): LiveState<MongocampDocument<N>>
export function useMongocampLive<T extends object = Record<string, unknown>>(name: string, options?: LiveOptions): LiveState<T>
export function useMongocampLive(name: string, options: LiveOptions = {}): LiveState<Record<string, unknown>> {
  const collection = useMongocampCollection(name)
  const url = useMongocampUrl()
  const session = useMongocampStorage()
  // the rows of the first load (the default of the module when none is given): a patch never grows the list beyond them (2.5.0)
  const rows = options.rowsPerPage ?? useRuntimeConfig().public.mongocamp?.paginationSize
  const mode = options.mode ?? (options.sort !== undefined || options.page !== undefined ? 'refetch' : 'patch')

  const documents = ref<Record<string, unknown>[]>([]) as Ref<Record<string, unknown>[]>
  const status = ref<LiveStatus>('idle')
  const error = ref<MongocampRequestError | Error | null>(null)
  let abort: AbortController | undefined
  let reconnect: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let lastEventId: string | undefined
  let backoff = 1000
  let stopped = true

  const reload = async (): Promise<void> => {
    try {
      documents.value = await collection.find(options)
      error.value = null
    }
    catch (caught) {
      error.value = caught as MongocampRequestError
    }
  }

  const refetch = (): void => {
    clearTimeout(debounce)
    debounce = setTimeout(() => void reload(), RefetchDebounce)
  }

  const apply = (event: string, data: Record<string, unknown>): void => {
    // 2.10.0: `refresh` — too many documents refer to a changed document (followRefs)
    if (event === 'reset' || event === 'refresh') {
      void reload()
      return
    }
    if (mode === 'refetch') {
      refetch()
      return
    }
    const id = documentId(fromExtendedJson({ _id: data.id }))
    const others = documents.value.filter(document => documentId(document) !== id)
    if (event === 'remove') {
      documents.value = others
    }
    else if (event === 'upsert' && data.document !== undefined) {
      const document = markExpanded(fromExtendedJson<Record<string, unknown>>(data.document), options.expand)
      const index = documents.value.findIndex(entry => documentId(entry) === id)
      if (index < 0 && typeof rows === 'number' && rows > 0 && documents.value.length >= rows) {
        // a new document on a full list: the server decides which documents the first rows are
        refetch()
        return
      }
      documents.value = index < 0 ? [...documents.value, document] : documents.value.map((entry, position) => (position === index ? document : entry))
    }
  }

  const startPolling = (): void => {
    status.value = 'polling'
    if (!pollingExplained) {
      pollingExplained = true
      console.info('[mongocamp] live updates need a replica set (change streams); the list is loaded every few seconds instead')
    }
    clearInterval(poll)
    poll = setInterval(() => void reload(), options.pollInterval ?? 5000)
  }

  const connect = async (): Promise<void> => {
    if (stopped) {
      return
    }
    status.value = 'connecting'
    abort = new AbortController()
    const query = new URLSearchParams()
    if (options.filter !== undefined && options.filter !== '') {
      query.set('filter', options.filter)
    }
    // 2.4.0: the upserts carry the expanded references like the first load
    for (const field of options.expand ?? []) {
      query.append('expand', field)
    }
    if (options.filterCaseInsensitive) {
      query.set('filterCaseInsensitive', 'true')
    }
    if (options.followRefs === true && (options.expand ?? []).length > 0) {
      query.set('followRefs', 'true')
    }
    const headers: Record<string, string> = { accept: 'text/event-stream' }
    if (session.value.token) {
      headers.authorization = `Bearer ${session.value.token}`
    }
    if (lastEventId !== undefined) {
      headers['last-event-id'] = lastEventId
    }
    try {
      const search = query.toString()
      const response = await fetch(`${url}/mongodb/collections/${encodeURIComponent(name)}/documents/watch${search === '' ? '' : `?${search}`}`, { headers, signal: abort.signal })
      if (response.status === 501) {
        startPolling()
        return
      }
      if (!response.ok || response.body === null) {
        throw Object.assign(new Error(response.headers.get('x-error-message') ?? `live updates failed with status ${response.status}`), { status: response.status })
      }
      status.value = 'live'
      backoff = 1000
      const parse = createSseParser((message) => {
        if (message.id !== undefined) {
          lastEventId = message.id
        }
        let data: Record<string, unknown>
        try {
          data = message.data === '' ? {} : JSON.parse(message.data) as Record<string, unknown>
        }
        catch {
          // 2.5.0: an event that is no JSON is reported and skipped; before, it ended the stream and reconnected silently
          error.value = new Error(`live updates: the data of the event ${message.event} is no JSON`)
          return
        }
        apply(message.event, data)
      })
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) {
          break
        }
        parse(value)
      }
    }
    catch (caught) {
      if (stopped) {
        return
      }
      const failure = caught as Error & { status?: number }
      // a session that is no longer valid or a missing grant: retrying does not help
      if (failure.status === 401 || failure.status === 403) {
        error.value = failure
        status.value = 'error'
        return
      }
    }
    if (!stopped) {
      status.value = 'connecting'
      reconnect = setTimeout(() => void connect(), backoff)
      backoff = Math.min(backoff * 2, MaxBackoff)
    }
  }

  const start = async (): Promise<void> => {
    if (!stopped) {
      return
    }
    stopped = false
    await reload()
    // 2.5.0: a session that is not valid or a missing grant (401 / 403 of the first load): no stream that would fail the same way
    const failedStatus = (error.value as { status?: number } | null)?.status
    if (failedStatus === 401 || failedStatus === 403) {
      status.value = 'error'
      stopped = true
      return
    }
    void connect()
  }

  const stop = (): void => {
    stopped = true
    abort?.abort()
    clearTimeout(reconnect)
    clearTimeout(debounce)
    clearInterval(poll)
    status.value = 'stopped'
  }

  if (options.immediate !== false) {
    if (getCurrentInstance() !== null) {
      onMounted(() => void start())
    }
    else if (import.meta.client) {
      void start()
    }
  }
  if (getCurrentScope() !== undefined) {
    onScopeDispose(stop)
  }
  return { documents, status, error, start, stop, reload }
}
