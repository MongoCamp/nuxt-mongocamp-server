import type { ClientSession } from 'mongodb'
import { createHooks } from 'hookable'
import type { UserInformation } from '../auth/model'

/**
 * Before-hooks of the document writes. Unlike the events of the `EventBus` (notifications after a write, not awaited, failures only logged),
 * an interceptor runs before the write, is awaited, and may change the write or refuse it:
 *
 * - the listeners run one after another in the order they were registered, each one sees the changes of the ones before;
 * - a listener changes the write in place on the payload (`event.documents.push(...)`, `event.filter = {...}`); the route reads the payload
 *   back after all listeners ran;
 * - a listener refuses the write by throwing: a `MongocampError` is answered with its status (e.g. `MongocampError.badRequest(...)`), any
 *   other error with 500 (and logged). Nothing is written then;
 * - the stages (`InterceptorStage`) order the interceptors of different purposes: `guard` → `change` → hooks of the host → `validate` →
 *   `system`; within a stage the order of registration counts.
 */

type Document = Record<string, unknown>

/** The fields of every interceptor payload. */
export interface InterceptorBase {
  user: UserInformation
  /** The collection as given in the path (`orders`, or `otherdb:orders` for another database). */
  collectionName: string
  /** The database of the collection, resolved (the default database when the path names none). */
  databaseName: string
  /** The user has an administrator role (2.3.0; set by the routes, absent in payloads built elsewhere). */
  isAdmin?: boolean
  /**
   * The administrator who sent the request when it acts for `user` (2.7.0, header `X-AUTH-ACT-AS`); `user` and `isAdmin` are then the
   * ones of the user it acts for.
   */
  actedBy?: UserInformation
  /**
   * An administrator asked to keep the `updatedAt` / `updatedBy` it sends (2.8.0, header `X-MONGOCAMP-KEEP-TIMESTAMPS`, or the option
   * `keepTimestamps` of a server collection); honoured where `timestamps.preserveOnUpdate` is set.
   */
  keepTimestamps?: true
  /**
   * The session of a transaction (2.10.0, `server.transaction()` / `POST /batch`): a hook that reads or writes with the driver passes it
   * (`{ session: event.session }`) to take part in the transaction. Absent outside transactions.
   */
  session?: ClientSession
}

export interface WriteInterceptorPayloads {
  /** Documents to insert: one for `PUT …/documents`, all of the request for `insertMany`, one batch for an import. */
  'document:beforeInsert': InterceptorBase & {
    documents: Document[]
    source: 'insert' | 'insertMany' | 'import'
    /** For an import the line numbers of the documents (1-based); not set for the other sources, where the position is the index. */
    lines?: number[]
  }
  /**
   * A document that replaces the one matched by `filter` (`PATCH …/documents/{id}`). `onNoMatch` (2.3.0): called by the route when the
   * write matched nothing, before it answers 404 — a hook that narrowed the filter (e.g. by a version) can explain why by throwing (409).
   */
  'document:beforeReplace': InterceptorBase & { filter: Document, document: Document, onNoMatch?: () => void | Promise<void>, draft?: DraftAction }
  /** An operator update (`$set`, ...) for the documents matched by `filter`; `many` for `updateMany`. `onNoMatch` as for a replace (single). */
  'document:beforeUpdate': InterceptorBase & { filter: Document, update: Document, many: boolean, onNoMatch?: () => void | Promise<void> }
  /**
   * A delete of the documents matched by `filter`; `many` for `deleteMany`. A hook that sets `instead` (2.3.0) turns the delete into this
   * update (e.g. a deleted mark); the request is answered as a delete with the number of matched documents.
   */
  'document:beforeDelete': InterceptorBase & { filter: Document, many: boolean, instead?: { update: Document } }
  /**
   * Every read of documents (2.3.0) and the target of every update, replace and delete: a hook narrows what the request may see by pushing
   * conditions to `scopes` (`event.scopes.push({ tenant: 'a' })`); they are combined with the filter of the client by `$and`, so no client
   * filter widens them. `filter` is the filter of the client (to look at, changing it has no effect). `withDeleted`: an administrator asked
   * for soft-deleted documents too (`withDeleted=true`). `drafts` (2.11.0): an editor reads the working copies (`drafts=true`), also of
   * documents that were never published.
   */
  'document:beforeRead': InterceptorBase & { filter: Document, operation: ReadOperation, scopes: Document[], withDeleted: boolean, drafts?: boolean }
}

/**
 * The kind of request a `document:beforeRead` scopes; `write` for the target of an update, replace or delete; `expand` (2.4.0) for the
 * documents a reference of another collection is expanded to.
 */
/**
 * A change of the drafts of a document (2.11.0, collections declared with `drafts`), set on the replace that the routes `publish`,
 * `unpublish` and `discard-draft` do: the `drafts` behaviour writes the published state instead of a working copy.
 */
export type DraftAction = 'publish' | 'unpublish' | 'discard'

export type ReadOperation = 'list' | 'search' | 'count' | 'get' | 'export' | 'distinct' | 'aggregate' | 'schema' | 'write' | 'restore' | 'watch' | 'expand'

export type InterceptorName = keyof WriteInterceptorPayloads
export type WriteInterceptor<N extends InterceptorName> = (payload: WriteInterceptorPayloads[N]) => void | Promise<void>

type InterceptorMap = { [N in InterceptorName]: WriteInterceptor<N> }

/**
 * The order of the interceptors of one write: `guard` (the server's own checks of what a client may write, e.g. protected fields), `change`
 * (default: hooks that change or refuse the write), then the hooks of the host (Nitro), `validate` (the schemas of declared collections)
 * and `system` (fields that the server writes after the validation, e.g. timestamps).
 */
export type InterceptorStage = 'guard' | 'change' | 'validate' | 'system'

const stagesBeforeHost: readonly InterceptorStage[] = ['guard', 'change']
const stagesAfterHost: readonly InterceptorStage[] = ['validate', 'system']

/**
 * A hook system of the host that runs the interceptors too, e.g. the hooks of a Nitro app (`mongocamp:document:beforeInsert`). `listens`
 * is asked on every write, so hooks that the host adds later count right away; `call` is awaited.
 */
export interface InterceptorTarget {
  listens: (name: InterceptorName) => boolean
  call: (name: InterceptorName, payload: WriteInterceptorPayloads[InterceptorName]) => unknown
}

export class WriteInterceptors {
  private readonly stages = new Map<InterceptorStage, { hooks: ReturnType<typeof createHooks<InterceptorMap>>, counts: Map<InterceptorName, number> }>(
    [...stagesBeforeHost, ...stagesAfterHost].map(stage => [stage, { hooks: createHooks<InterceptorMap>(), counts: new Map() }]),
  )

  private readonly targets = new Set<InterceptorTarget>()

  /** Registers an interceptor (stage `change` unless given); the returned function removes it. */
  on<N extends InterceptorName>(name: N, interceptor: WriteInterceptor<N>, options: { stage?: InterceptorStage } = {}): () => void {
    const { hooks, counts } = this.stages.get(options.stage ?? 'change')!
    counts.set(name, (counts.get(name) ?? 0) + 1)
    const remove = hooks.hook(name, interceptor as InterceptorMap[N])
    let removed = false
    return () => {
      if (!removed) {
        removed = true
        counts.set(name, (counts.get(name) ?? 1) - 1)
        remove()
      }
    }
  }

  /** Runs the interceptors in a hook system of the host as well (`connectHooks`), after the stages `guard` and `change`; the returned function stops it. */
  forward(target: InterceptorTarget): () => void {
    this.targets.add(target)
    return () => {
      this.targets.delete(target)
    }
  }

  private targetsFor(name: InterceptorName): InterceptorTarget[] {
    return [...this.targets].filter(target => target.listens(name))
  }

  private registered(stage: InterceptorStage, name: InterceptorName): boolean {
    return (this.stages.get(stage)!.counts.get(name) ?? 0) > 0
  }

  /** Whether an interceptor is registered (here or in a host), so that a route builds no payload when nobody waits for it. */
  has(name: InterceptorName): boolean {
    return [...this.stages.keys()].some(stage => this.registered(stage, name)) || this.targetsFor(name).length > 0
  }

  private async runStage<N extends InterceptorName>(stage: InterceptorStage, name: N, payload: WriteInterceptorPayloads[N]): Promise<void> {
    if (this.registered(stage, name)) {
      // callHook of hookable runs the hooks serially and awaits each one
      await (this.stages.get(stage)!.hooks.callHook as (name: N, payload: WriteInterceptorPayloads[N]) => Promise<unknown>)(name, payload)
    }
  }

  /**
   * Runs the interceptors stage by stage, one after another, and answers the payload with their changes. Rejects with the error of the first
   * interceptor that throws; the later ones do not run.
   */
  async run<N extends InterceptorName>(name: N, payload: WriteInterceptorPayloads[N]): Promise<WriteInterceptorPayloads[N]> {
    for (const stage of stagesBeforeHost) {
      await this.runStage(stage, name, payload)
    }
    for (const target of this.targetsFor(name)) {
      await target.call(name, payload as WriteInterceptorPayloads[InterceptorName])
    }
    for (const stage of stagesAfterHost) {
      await this.runStage(stage, name, payload)
    }
    return payload
  }
}
