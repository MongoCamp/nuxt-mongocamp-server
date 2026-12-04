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
  const embedding = declared?.behaviours.embedding
  // 3.0.0: the vector of an embedding and its hash, unless the declaration makes them readable
  const drafts = [...(declared?.behaviours.drafts !== undefined ? DraftPaths : []), ...(embedding !== undefined && !embedding.readable ? [embedding.field, embedding.hashField] : [])]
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

/** The variables that stand for the whole document in an expression (`$$ROOT.salary`, `{ $objectToArray: '$$ROOT' }`). */
const DocumentVariables = ['$$ROOT', '$$CURRENT']

/** The operators that name a field by a plain string (`{ $getField: 'salary' }`, `{ $getField: { field: 'salary', input: ... } }`). */
const FieldNameOperators = ['$getField', '$setField', '$unsetField']

/** The path an expression string refers to: `'$salary'` → `salary`, `'$$ROOT.salary'` → `salary`, `'$$ROOT'` → `''` (all). */
function expressionPath(value: string): string | undefined {
  if (value.startsWith('$$')) {
    const dot = value.indexOf('.')
    const variable = dot === -1 ? value : value.slice(0, dot)
    // other variables ($$NOW, $$this of $map, ...) refer to values that are checked where they are bound
    return DocumentVariables.includes(variable) ? (dot === -1 ? '' : value.slice(dot + 1)) : undefined
  }
  return value.startsWith('$') ? value.slice(1) : undefined
}

function referencedBy(path: string, protectedPaths: readonly string[]): string | undefined {
  return path === '' ? protectedPaths[0] : protectedPaths.find(entry => overlaps(path, entry))
}

/** The field a `$getField` family operator names; `''` (all) when the name is computed and cannot be checked. */
function operatorField(argument: unknown): string | undefined {
  if (typeof argument === 'string') {
    return argument.startsWith('$') ? undefined : argument
  }
  if (argument !== null && typeof argument === 'object' && 'field' in argument) {
    const field = (argument as { field: unknown }).field
    if (typeof field === 'string') {
      return field.startsWith('$') ? '' : field
    }
    const literal = field !== null && typeof field === 'object' ? (field as { $literal?: unknown }).$literal : undefined
    return typeof literal === 'string' ? literal : ''
  }
  return undefined
}

/**
 * The protected path a value refers to, as a key (filter, sort, projection; with `keys`) or in an expression: `'$salary'`, `'$$ROOT'` and
 * `'$$ROOT.salary'` (3.0.0), `{ $getField: 'salary' }` (3.0.0; a computed name counts as all fields); undefined when none.
 */
export function referencedPath(value: unknown, hidden: readonly string[], options: { keys?: boolean } = {}): string | undefined {
  if (hidden.length === 0) {
    return undefined
  }
  const keys = options.keys ?? true
  if (typeof value === 'string') {
    const path = expressionPath(value)
    return path === undefined ? undefined : referencedBy(path, hidden)
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = referencedPath(entry, hidden, options)
      if (found !== undefined) {
        return found
      }
    }
    return undefined
  }
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, entry] of Object.entries(value)) {
      let found: string | undefined
      if (!key.startsWith('$')) {
        found = keys ? hidden.find(path => overlaps(key, path)) : undefined
      }
      else if (FieldNameOperators.includes(key)) {
        const field = operatorField(entry)
        found = field === undefined ? undefined : referencedBy(field, hidden)
      }
      found ??= referencedPath(entry, hidden, options)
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
