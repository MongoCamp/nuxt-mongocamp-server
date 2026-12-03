import type { Document } from 'mongodb'
import type { AuthorizedUser } from '../auth/model'
import { actingIdentity } from '../auth/model'
import { deniedFieldPaths } from '../collections/access'
import { DraftPaths } from '../collections/drafts'
import { stripDocument } from '../collections/protect'
import type { MongocampContext } from '../context'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'

/**
 * Field read rules on the answers (2.10.0, `fields` of a declaration): the paths a caller may not read are removed from every answer
 * (reads, expand, export, aggregation, live events, the stored document of a 409) and may not be used in filters, sorts, projections or
 * distinct — otherwise their values could be probed. An additional step next to the secret fields of `mc_users` (`secrets.ts`), which
 * stay as they are. Collections without field rules answer an empty list and nothing is done.
 */

/** The paths the caller may not read in a collection; empty without field rules. */
export function hiddenPaths(context: Pick<MongocampContext, 'collections' | 'database'>, user: AuthorizedUser, collection: string): Promise<string[]> {
  // nothing declared (also contexts of tests and tools without a registry): nothing hidden
  const declared = (context.collections as typeof context.collections | undefined)?.resolve(context, collection)
  // 2.11.0: the working copy of drafts is hidden from every answer (editors read it merged, `drafts=true`)
  const drafts = declared?.behaviours.drafts !== undefined ? DraftPaths : []
  if (declared?.fieldRules === undefined) {
    return Promise.resolve([...drafts])
  }
  const { user: acting, isAdmin } = actingIdentity(user)
  return deniedFieldPaths(declared, { user: acting, isAdmin }, collection, 'read').then(denied => [...denied, ...drafts])
}

/** A path and a hidden path overlap: the same field, a field inside it, or an object that contains it. */
export function overlaps(path: string, hidden: string): boolean {
  return path === hidden || path.startsWith(`${hidden}.`) || hidden.startsWith(`${path}.`)
}

/** The hidden path a value refers to: as a key (filter, sort, projection) or as an expression (`'$salary'`); undefined when none. */
export function referencedPath(value: unknown, hidden: readonly string[]): string | undefined {
  if (hidden.length === 0) {
    return undefined
  }
  if (typeof value === 'string') {
    return value.startsWith('$') ? hidden.find(path => overlaps(value.slice(1), path)) : undefined
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = referencedPath(entry, hidden)
      if (found !== undefined) {
        return found
      }
    }
    return undefined
  }
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, entry] of Object.entries(value)) {
      const found = (!key.startsWith('$') ? hidden.find(path => overlaps(key, path)) : undefined) ?? referencedPath(entry, hidden)
      if (found !== undefined) {
        return found
      }
    }
  }
  return undefined
}

/** 403 when a filter, sort or projection of the caller uses a hidden field. */
export function refuseHiddenReferences(hidden: readonly string[], ...values: unknown[]): void {
  for (const value of values) {
    const path = referencedPath(value, hidden)
    if (path !== undefined) {
      throw MongocampError.forbidden(`the field ${path} is not readable for this user: it cannot be used in filters, sorts or projections`, ErrorCodes.accessDenied)
    }
  }
}

/** The document without the hidden paths (a copy where a path goes through it); the same document without hidden paths. */
export function withoutHidden<T extends Document>(document: T, hidden: readonly string[]): T {
  return hidden.length === 0 ? document : stripDocument(document, hidden) as T
}
