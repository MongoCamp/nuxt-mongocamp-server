import type { Document } from 'mongodb'
import type { AuthorizedUser } from '../auth/model'
import { actingIdentity } from '../auth/model'
import { databaseOf, parseCollectionName } from '../collections/names'
import type { MongocampContext } from '../context'
import type { ReadOperation } from '../events/interceptors'
import { MongocampError } from '../http/errors'

/**
 * The scope of a read (2.3.0): the conditions of the `document:beforeRead` hooks (soft delete, owner, tenancy of an application) combined
 * with the filter of the client. Every route that reads documents, and every update, replace and delete for its target, goes through it;
 * without a hook nothing is done.
 */

/** The filter with the scopes, combined by `$and`; empty parts are left out. */
export function combineScopes(filter: Document, scopes: readonly Document[]): Document {
  const parts = [filter, ...scopes].filter(part => Object.keys(part).length > 0)
  return parts.length === 0 ? {} : parts.length === 1 ? parts[0]! : { $and: parts }
}

/** The filter of a request with the scopes of the hooks. */
export async function readScope(context: Pick<MongocampContext, 'interceptors' | 'database'>, user: AuthorizedUser, collection: string, filter: Document, operation: ReadOperation, options: ScopeOptions = {}): Promise<Document> {
  return (await readScopeParts(context, user, collection, filter, operation, options)).filter
}

export interface ScopeOptions {
  /** Soft-deleted documents too (an administrator's `withDeleted=true`, checked by the route). */
  withDeleted?: boolean | undefined
  /** The working copies of a collection with `drafts` (2.11.0, `drafts=true`, checked by the service). */
  drafts?: boolean | undefined
}

/** The filter of a request with the scopes (`filter`) and the scopes alone (`scope`, e.g. for the column sample of a csv export). */
export async function readScopeParts(context: Pick<MongocampContext, 'interceptors' | 'database'>, user: AuthorizedUser, collection: string, filter: Document, operation: ReadOperation, options: ScopeOptions = {}): Promise<{ filter: Document, scope: Document }> {
  if (!context.interceptors.has('document:beforeRead')) {
    return { filter, scope: {} }
  }
  const databaseName = databaseOf(context.database, parseCollectionName(collection)).databaseName
  const payload = await context.interceptors.run('document:beforeRead', { ...actingIdentity(user), collectionName: collection, databaseName, filter, operation, scopes: [], withDeleted: options.withDeleted === true, ...(options.drafts === true ? { drafts: true } : {}) })
  return { filter: combineScopes(filter, payload.scopes), scope: combineScopes({}, payload.scopes) }
}

/** `withDeleted=true` of a read route (2.3.0): soft-deleted documents too, for the administrators of the collection only (403 otherwise). */
export function withDeletedOf(params: URLSearchParams, user: AuthorizedUser, collection: string): ScopeOptions {
  const value = params.get('withDeleted')
  if (value === null || value === '' || value === 'false') {
    return {}
  }
  if (value !== 'true') {
    throw MongocampError.decodeFailure('query parameter withDeleted', 'true or false')
  }
  // 3.1.1: under X-AUTH-ACT-AS the user acted for decides
  if (!user.acting.canAdministrate(collection)) {
    throw MongocampError.forbidden('withDeleted needs the administrate grant of the collection')
  }
  return { withDeleted: true }
}

/** `drafts=true` of a read route (2.11.0): the working copies of a collection with drafts (checked by the service). */
export function draftsOf(params: URLSearchParams): ScopeOptions {
  const value = params.get('drafts')
  if (value === null || value === '' || value === 'false') {
    return {}
  }
  if (value !== 'true') {
    throw MongocampError.decodeFailure('query parameter drafts', 'true or false')
  }
  return { drafts: true }
}
