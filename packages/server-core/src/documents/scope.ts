import type { Document } from 'mongodb'
import type { AuthorizedUser } from '../auth/model'
import { databaseOf, parseCollectionName } from '../collections/names'
import type { MongocampContext } from '../context'
import type { ReadOperation } from '../events/interceptors'

/**
 * The scope of a read (2.4.0): the conditions of the `document:beforeRead` hooks (soft delete, owner, tenancy of an application) combined
 * with the filter of the client. Every route that reads documents, and every update, replace and delete for its target, goes through it;
 * without a hook nothing is done.
 */

/** The filter with the scopes, combined by `$and`; empty parts are left out. */
export function combineScopes(filter: Document, scopes: readonly Document[]): Document {
  const parts = [filter, ...scopes].filter(part => Object.keys(part).length > 0)
  return parts.length === 0 ? {} : parts.length === 1 ? parts[0]! : { $and: parts }
}

/** The filter of a request with the scopes of the hooks. */
export async function readScope(context: Pick<MongocampContext, 'interceptors' | 'database'>, user: AuthorizedUser, collection: string, filter: Document, operation: ReadOperation): Promise<Document> {
  return (await readScopeParts(context, user, collection, filter, operation)).filter
}

/** The filter of a request with the scopes (`filter`) and the scopes alone (`scope`, e.g. for the column sample of a csv export). */
export async function readScopeParts(context: Pick<MongocampContext, 'interceptors' | 'database'>, user: AuthorizedUser, collection: string, filter: Document, operation: ReadOperation): Promise<{ filter: Document, scope: Document }> {
  if (!context.interceptors.has('document:beforeRead')) {
    return { filter, scope: {} }
  }
  const databaseName = databaseOf(context.database, parseCollectionName(collection)).databaseName
  const payload = await context.interceptors.run('document:beforeRead', { user: user.user, collectionName: collection, databaseName, filter, operation, scopes: [] })
  return { filter: combineScopes(filter, payload.scopes), scope: combineScopes({}, payload.scopes) }
}
