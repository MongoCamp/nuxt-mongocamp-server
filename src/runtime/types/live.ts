import type { Ref } from 'vue'
import type { CollectionFindOptions, MongocampRequestError } from './collection'

/** The types of `useMongocampLive` (3.0.0: without `#app`, see `collection.ts`). */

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
