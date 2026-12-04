import type { ClientSession, Document } from 'mongodb'
import type { UserInformation } from '../auth/model'
import type { MongocampContext } from '../context'
import type { ReadOperation, WriteInterceptorPayloads } from '../events/interceptors'
import type { MongocampCollectionDefinition } from './declarations'

/**
 * Hooks in the declaration (3.0.0): before-hooks of one collection, typed by its schema, without the `Record<string, unknown>` casts of the
 * Nitro hooks `mongocamp:document:before*` (which stay for cross-cutting code):
 *
 *   defineMongocampCollection({
 *     name: 'orders',
 *     schema,
 *     hooks: {
 *       beforeInsert(order) { order.customer = order.customer.trim() },
 *       beforeDelete({ isAdmin }) { if (!isAdmin) throw MongocampError.forbidden('orders are kept') },
 *     },
 *   })
 *
 * A hook changes the document in place or answers a new one, refuses the write by throwing (a `MongocampError` with its status), and may be
 * async. They run in the stage `change`: after the guard (fields a client may not write are gone), before the Nitro hooks, the validation
 * and the behaviours of the stage `system` (timestamps, owner, tenant, version, audit), so the document is the input of the schema.
 */

/** What every hook gets besides the document. */
export interface DeclarationHookContext {
  user: UserInformation
  isAdmin: boolean
  /** The collection as given in the path, and its database. */
  collectionName: string
  databaseName: string
  /** The administrator who acts for `user` (`X-AUTH-ACT-AS`). */
  actedBy?: UserInformation | undefined
  /** The session of a transaction; pass it to driver calls. */
  session?: ClientSession | undefined
}

// eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- a hook answers nothing (changed in place) or a replacement
type Answer<T> = void | T | Promise<void | T>

export interface DeclarationHooks<Doc = Record<string, unknown>> {
  /** Each document of an insert (`insert`, `insertMany`, import); `index` is its position in the request. */
  beforeInsert?: (document: Doc, context: DeclarationHookContext & { source: 'insert' | 'insertMany' | 'import', index: number }) => Answer<Doc>
  /** The document that replaces the one of `filter`. */
  beforeReplace?: (document: Doc, context: DeclarationHookContext & { filter: Document }) => Answer<Doc>
  /** The update operators (`{ $set: ... }`) for the documents of `filter`. */
  beforeUpdate?: (update: Document, context: DeclarationHookContext & { filter: Document, many: boolean }) => Answer<Document>
  /** A delete of the documents of `filter`. */
  beforeDelete?: (context: DeclarationHookContext & { filter: Document, many: boolean }) => void | Promise<void>
  /** Every read and the target of every write: a filter it answers narrows what the request sees (pushed to the scopes). */
  beforeRead?: (context: DeclarationHookContext & { filter: Document, operation: ReadOperation }) => Answer<Document | undefined>
}

function contextOf(event: WriteInterceptorPayloads[keyof WriteInterceptorPayloads]): DeclarationHookContext {
  return {
    user: event.user,
    isAdmin: event.isAdmin === true,
    collectionName: event.collectionName,
    databaseName: event.databaseName,
    ...(event.actedBy !== undefined ? { actedBy: event.actedBy } : {}),
    ...(event.session !== undefined ? { session: event.session } : {}),
  }
}

/** Registers the hooks of the declarations of `own` (stage `change`); the returned function removes them. */
export function registerDeclarationHooks(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  const hooksOf = (collection: string): DeclarationHooks | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) ? declared.definition.hooks as DeclarationHooks | undefined : undefined
  }
  const { interceptors } = context
  const removers = [
    interceptors.on('document:beforeInsert', async (event) => {
      const hook = hooksOf(event.collectionName)?.beforeInsert
      if (hook !== undefined) {
        for (const [index, document] of event.documents.entries()) {
          const answer = await hook(document, { ...contextOf(event), source: event.source, index })
          if (answer !== undefined) {
            event.documents[index] = answer
          }
        }
      }
    }),
    interceptors.on('document:beforeReplace', async (event) => {
      const hook = hooksOf(event.collectionName)?.beforeReplace
      if (hook !== undefined) {
        const answer = await hook(event.document, { ...contextOf(event), filter: event.filter })
        if (answer !== undefined) {
          event.document = answer
        }
      }
    }),
    interceptors.on('document:beforeUpdate', async (event) => {
      const hook = hooksOf(event.collectionName)?.beforeUpdate
      if (hook !== undefined) {
        const answer = await hook(event.update, { ...contextOf(event), filter: event.filter, many: event.many })
        if (answer !== undefined) {
          event.update = answer
        }
      }
    }),
    interceptors.on('document:beforeDelete', async (event) => {
      await hooksOf(event.collectionName)?.beforeDelete?.({ ...contextOf(event), filter: event.filter, many: event.many })
    }),
    interceptors.on('document:beforeRead', async (event) => {
      const hook = hooksOf(event.collectionName)?.beforeRead
      if (hook !== undefined) {
        const scope = await hook({ ...contextOf(event), filter: event.filter, operation: event.operation })
        if (scope !== undefined && scope !== null && Object.keys(scope).length > 0) {
          event.scopes.push(scope)
        }
      }
    }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}
