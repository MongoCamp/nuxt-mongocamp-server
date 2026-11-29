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
 * - interceptors of the stage `validate` (the schemas of declared collections) run after all others, also after the hooks of the host, so
 *   they check the documents as they are written.
 */

type Document = Record<string, unknown>

/** The fields of every interceptor payload. */
export interface InterceptorBase {
  user: UserInformation
  /** The collection as given in the path (`orders`, or `otherdb:orders` for another database). */
  collectionName: string
  /** The database of the collection, resolved (the default database when the path names none). */
  databaseName: string
}

export interface WriteInterceptorPayloads {
  /** Documents to insert: one for `PUT …/documents`, all of the request for `insertMany`, one batch for an import. */
  'document:beforeInsert': InterceptorBase & {
    documents: Document[]
    source: 'insert' | 'insertMany' | 'import'
    /** For an import the line numbers of the documents (1-based); not set for the other sources, where the position is the index. */
    lines?: number[]
  }
  /** A document that replaces the one matched by `filter` (`PATCH …/documents/{id}`). */
  'document:beforeReplace': InterceptorBase & { filter: Document, document: Document }
  /** An operator update (`$set`, ...) for the documents matched by `filter`; `many` for `updateMany`. */
  'document:beforeUpdate': InterceptorBase & { filter: Document, update: Document, many: boolean }
  /** A delete of the documents matched by `filter`; `many` for `deleteMany`. */
  'document:beforeDelete': InterceptorBase & { filter: Document, many: boolean }
}

export type InterceptorName = keyof WriteInterceptorPayloads
export type WriteInterceptor<N extends InterceptorName> = (payload: WriteInterceptorPayloads[N]) => void | Promise<void>

type InterceptorMap = { [N in InterceptorName]: WriteInterceptor<N> }

/** `change` (default): may change or refuse the write; `validate`: runs after every `change` interceptor and the hooks of the host. */
export type InterceptorStage = 'change' | 'validate'

/**
 * A hook system of the host that runs the interceptors too, e.g. the hooks of a Nitro app (`mongocamp:document:beforeInsert`). `listens`
 * is asked on every write, so hooks that the host adds later count right away; `call` is awaited.
 */
export interface InterceptorTarget {
  listens: (name: InterceptorName) => boolean
  call: (name: InterceptorName, payload: WriteInterceptorPayloads[InterceptorName]) => unknown
}

export class WriteInterceptors {
  private readonly hooks = createHooks<InterceptorMap>()
  private readonly validators = createHooks<InterceptorMap>()
  private readonly listeners = new Map<InterceptorName, number>()
  private readonly validatorCount = new Map<InterceptorName, number>()
  private readonly targets = new Set<InterceptorTarget>()

  /** Registers an interceptor (stage `change` unless given); the returned function removes it. */
  on<N extends InterceptorName>(name: N, interceptor: WriteInterceptor<N>, options: { stage?: InterceptorStage } = {}): () => void {
    const [hooks, counts] = options.stage === 'validate' ? [this.validators, this.validatorCount] : [this.hooks, this.listeners]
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

  /** Runs the interceptors in a hook system of the host as well (`connectHooks`), after the ones registered here; the returned function stops it. */
  forward(target: InterceptorTarget): () => void {
    this.targets.add(target)
    return () => {
      this.targets.delete(target)
    }
  }

  private targetsFor(name: InterceptorName): InterceptorTarget[] {
    return [...this.targets].filter(target => target.listens(name))
  }

  /** Whether an interceptor is registered (here or in a host), so that a route builds no payload when nobody waits for it. */
  has(name: InterceptorName): boolean {
    return (this.listeners.get(name) ?? 0) > 0 || (this.validatorCount.get(name) ?? 0) > 0 || this.targetsFor(name).length > 0
  }

  /**
   * Runs the interceptors one after another and answers the payload with their changes. Rejects with the error of the first interceptor
   * that throws; the later ones do not run.
   */
  async run<N extends InterceptorName>(name: N, payload: WriteInterceptorPayloads[N]): Promise<WriteInterceptorPayloads[N]> {
    if ((this.listeners.get(name) ?? 0) > 0) {
      // callHook of hookable runs the hooks serially and awaits each one
      await (this.hooks.callHook as (name: N, payload: WriteInterceptorPayloads[N]) => Promise<unknown>)(name, payload)
    }
    for (const target of this.targetsFor(name)) {
      await target.call(name, payload as WriteInterceptorPayloads[InterceptorName])
    }
    if ((this.validatorCount.get(name) ?? 0) > 0) {
      await (this.validators.callHook as (name: N, payload: WriteInterceptorPayloads[N]) => Promise<unknown>)(name, payload)
    }
    return payload
  }
}
