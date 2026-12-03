import type { Document } from 'mongodb'
import { BSON, ObjectId } from 'mongodb'
import type { Schemas } from '../api-types'
import { AuthorizedUser } from '../auth/model'
import { convertToOperationMap, isPlainObject, pathIdFilter } from '../bson/request'
import { idToString } from '../bson/response'
import { setPath } from '../collections/protect'
import type { MongocampContext } from '../context'
import { MongocampError } from '../http/errors'
import type { CountMode } from '../http/paging'
import { DefaultRowsPerPage } from '../http/paging'
import { ConfigKeys } from '../config/definitions'
import { filterParameter } from '../lucene'
import type { ExpandedDocument, ExpandHead, ExpandPath } from '../collections/refs'
import { plainNumbers, projectionFromList, sortFromList } from './query'
import type { DocumentService } from './service'

/**
 * The documents of a collection in server code (2.4.0): `server.collection('orders', { user })` — the same operations as the API
 * (`DocumentService`), so grants, the read scope (owner, soft delete, hooks), validation, the behaviours (timestamps, version, audit) and
 * the events are the same as for a request of that user. No HTTP, no JSON: documents come and go as driver values (`ObjectId`, `Date`;
 * numbers as JavaScript numbers).
 *
 * For writes that must not go through the rules (migrations, bulk scripts) use the driver (`server.context.database`).
 */

/**
 * Who works with the collection: a user id, an authorized user, a `Request` (its credentials; in Nitro the request of the event), or
 * `'system'` — an administrator without grant checks and owner rules, for jobs and seeds.
 */
export type ServerCollectionUser = string | AuthorizedUser | Request | 'system'

export interface ServerCollectionOptions {
  user: ServerCollectionUser
  /**
   * Updates and replaces keep the `updatedAt` / `updatedBy` they send (2.8.0), where the collection's `timestamps.preserveOnUpdate`
   * allows it and the user is an administrator (or `'system'`). Like the header `X-MONGOCAMP-KEEP-TIMESTAMPS` of the API.
   */
  keepTimestamps?: boolean
}

export interface ServerFindOptions {
  /** A MongoDB filter, or a Lucene filter as text (`status:open AND qty:[1 TO 5]`). */
  filter?: Document | string
  /** `{ field: 1 | -1 }` or fields with `-` for descending. */
  sort?: Document | string[]
  projection?: Document | string[]
  page?: number
  rowsPerPage?: number
  count?: CountMode
  /** Soft-deleted documents too (administrators of the collection). */
  withDeleted?: boolean
  /** References to expand (2.4.0): declared ref fields, read with the grant and scope of their collection. */
  expand?: readonly string[]
  /** Full-text search (2.10.0, collections declared with `search`): the best matches first unless `sort` is given. */
  q?: string
  /** The working copies (2.11.0, collections declared with `drafts`), also of documents that were never published; for editors. */
  drafts?: boolean
}

export interface ServerPage<T> {
  documents: T[]
  page: number
  rowsPerPage: number
  countRows?: number
  countPages?: number
}

/** A document that was read (with `_id`), or its id. */
/** An id, or a document that was read (its `_id`; the schema type of a declared collection has an optional `_id`). */
export type ServerDocumentIdentity = string | number | ObjectId | { _id?: unknown }

/** The result of an expanding read: typed when the references are known, else `T` as before 2.10. */
export type ServerExpanded<T, Refs, K extends string, Collections> = string extends keyof Refs ? T : ExpandedDocument<T, Refs, ExpandHead<K, Refs>, Collections>

/**
 * The documents of a collection. `Refs` and `Collections` (2.10.0) type the result of `expand`: the references of the collection
 * (field → target name) and the documents of the targets by name (the Nuxt module fills both for declared collections).
 */
export interface ServerCollection<T, I = T, Refs = Record<string, string>, Collections = Record<never, never>> {
  readonly name: string
  find: {
    <K extends ExpandPath<Refs>>(options: ServerFindOptions & { expand: readonly K[] }): Promise<ServerExpanded<T, Refs, K, Collections>[]>
    (options?: ServerFindOptions): Promise<T[]>
  }
  findPage: {
    <K extends ExpandPath<Refs>>(options: ServerFindOptions & { expand: readonly K[] }): Promise<ServerPage<ServerExpanded<T, Refs, K, Collections>>>
    (options?: ServerFindOptions): Promise<ServerPage<T>>
  }
  /** The document, `null` when it is missing or not in the scope of the user. */
  findById: {
    <K extends ExpandPath<Refs>>(id: ServerDocumentIdentity, options: { withDeleted?: boolean, drafts?: boolean, expand: readonly K[] }): Promise<ServerExpanded<T, Refs, K, Collections> | null>
    (id: ServerDocumentIdentity, options?: { withDeleted?: boolean, drafts?: boolean, expand?: readonly string[] }): Promise<T | null>
  }
  count: (filter?: Document | string, options?: { withDeleted?: boolean, drafts?: boolean }) => Promise<number>
  insert: (document: I) => Promise<Schemas['InsertResponse']>
  insertMany: (documents: I[], options?: { ordered?: boolean }) => Promise<Schemas['InsertResponse']>
  /** Replaces the document; given the document that was read, its version is checked (409 when someone changed it in between). */
  replace: (target: ServerDocumentIdentity, document: I) => Promise<Schemas['UpdateResponse']>
  /** Sets the given fields (`null` removes one); given the document that was read, its version is checked. */
  update: (target: ServerDocumentIdentity, changes: Partial<T>) => Promise<Schemas['UpdateResponse']>
  updateMany: (filter: Document | string, changes: Partial<T>) => Promise<Schemas['UpdateResponse']>
  remove: (target: ServerDocumentIdentity) => Promise<Schemas['DeleteResponse']>
  removeMany: (filter: Document | string) => Promise<Schemas['DeleteResponse']>
  restore: (target: ServerDocumentIdentity) => Promise<Schemas['UpdateResponse']>
  /** The audit records of the document, newest first (collections declared with `audit`). */
  history: (target: ServerDocumentIdentity) => Promise<Document[]>
  /** Puts the document back to its state after (or before) an audit record (2.11.0); audited as `restore`. */
  restoreVersion: (target: ServerDocumentIdentity, auditId: string | ObjectId, options?: { state?: 'after' | 'before' }) => Promise<Schemas['UpdateResponse']>
  /** Makes the working copy the published state (2.11.0, collections with `drafts`); validated like a write. */
  publish: (target: ServerDocumentIdentity) => Promise<Schemas['UpdateResponse']>
  /** Makes the document a draft again (hidden from readers), with its pending changes. */
  unpublish: (target: ServerDocumentIdentity) => Promise<Schemas['UpdateResponse']>
  /** Drops the pending changes of a published document. */
  discardDraft: (target: ServerDocumentIdentity) => Promise<Schemas['UpdateResponse']>
}

/** The administrator of server code: every grant, no owner rule (`adminBypass`). */
export const SystemUser = new AuthorizedUser({ userId: 'system', password: '', apiKey: null, roles: ['system'] }, [{ name: 'system', isAdmin: true, collectionGrants: [] }])

/** The id of a target as the routes take it (the text of the path). */
function idOf(target: ServerDocumentIdentity): string {
  if (isPlainObject(target) && (!('_id' in target) || target._id === undefined || target._id === null)) {
    throw new MongocampError('the document has no _id', 400)
  }
  const id = isPlainObject(target) && '_id' in target ? target._id : target
  return id instanceof ObjectId ? id.toHexString() : idToString(id)
}

function isDocument(target: ServerDocumentIdentity): target is { _id: unknown } {
  return isPlainObject(target) && '_id' in target
}

/** `service`: the document service to use (2.10.0: one bound to the session of a transaction); default the server's. */
export function createServerCollection<T = Document, I = T, Refs = Record<string, string>, Collections = Record<never, never>>(context: MongocampContext, name: string, options: ServerCollectionOptions, service: DocumentService = context.documents): ServerCollection<T, I, Refs, Collections> {
  let resolved: Promise<AuthorizedUser> | undefined
  const user = (): Promise<AuthorizedUser> => {
    resolved ??= resolveUser().then(authorized => options.keepTimestamps === true ? authorized.keepingTimestamps() : authorized)
    return resolved
  }
  const resolveUser = async (): Promise<AuthorizedUser> => {
    const given = options.user
    if (given === 'system') {
      return SystemUser
    }
    if (given instanceof AuthorizedUser) {
      return given
    }
    if (given instanceof Request) {
      return context.auth.authenticate(given)
    }
    if (typeof given === 'string' && given !== '') {
      return context.auth.authorizedUser(given)
    }
    throw MongocampError.unauthorized('the server collection needs a user (an id, a request or \'system\')')
  }
  const filterOf = (filter: Document | string | undefined): Document => {
    if (filter === undefined) {
      return {}
    }
    return typeof filter === 'string' ? filterParameter(filter, { timeZone: context.config.string(ConfigKeys.FilterTimeZone), idFields: context.collections.refFields(context, name) }) : filter
  }
  const plain = (document: Document): T => plainNumbers(document) as T
  /** A version conflict carries the stored document as Extended JSON (for the API); server code gets it as driver values. */
  const decodedConflict = async <R>(write: Promise<R>): Promise<R> => {
    try {
      return await write
    }
    catch (error) {
      if (error instanceof MongocampError && error.current !== undefined) {
        throw new MongocampError(error.message, error.status, error.code, error.additionalInfo, error.issues, BSON.EJSON.deserialize(error.current, { relaxed: true }) as Record<string, unknown>)
      }
      throw error
    }
  }
  /** The version of a document that was read, as a field of the next write; nothing without versioning or with only an id. */
  const withVersion = (target: ServerDocumentIdentity, body: Document): Document => {
    const versioned = context.collections.resolve(context, name)?.behaviours.versioned
    if (versioned === undefined || !isDocument(target)) {
      return body
    }
    const version = versioned.field.split('.').reduce<unknown>((value, key) => (isPlainObject(value) ? value[key] : undefined), target)
    if (version === undefined) {
      return body
    }
    const copy = { ...body }
    setPath(copy, versioned.field, version)
    return copy
  }
  const page = async (find: ServerFindOptions = {}): Promise<ServerPage<T>> => {
    const request = {
      filter: filterOf(find.filter),
      sort: Array.isArray(find.sort) ? sortFromList(find.sort) : find.sort ?? {},
      projection: Array.isArray(find.projection) ? projectionFromList(find.projection) : find.projection ?? {},
    }
    const rowsPerPage = find.rowsPerPage ?? DefaultRowsPerPage
    const pageNumber = find.page ?? 1
    const result = await service.page(await user(), name, request, { rowsPerPage, page: pageNumber }, find.count ?? 'exact', { operation: 'list', withDeleted: find.withDeleted, drafts: find.drafts, expand: find.expand, q: find.q })
    return {
      documents: result.documents.map(plain),
      page: pageNumber,
      rowsPerPage,
      ...(result.info.allCount !== undefined ? { countRows: result.info.allCount } : {}),
      ...(result.info.pagesCount !== undefined ? { countPages: result.info.pagesCount } : {}),
    }
  }

  return {
    name,
    // the overloads only type the result of expand: one implementation each
    find: (async (find: ServerFindOptions = {}) => (await page(find)).documents) as ServerCollection<T, I, Refs, Collections>['find'],
    findPage: page as ServerCollection<T, I, Refs, Collections>['findPage'],
    findById: (async (id: ServerDocumentIdentity, read: { withDeleted?: boolean, drafts?: boolean, expand?: readonly string[] } = {}) => {
      const document = await service.get(await user(), name, idOf(id), read)
      return document === null ? null : plain(document)
    }) as ServerCollection<T, I, Refs, Collections>['findById'],
    count: async (filter, read = {}) => service.count(await user(), name, filterOf(filter), read),
    insert: async document => service.insert(await user(), name, document as Document),
    insertMany: async (documents, write = {}) => service.insertMany(await user(), name, documents as Document[], write.ordered ?? true),
    replace: async (target, document) => decodedConflict(service.replace(await user(), name, idOf(target), withVersion(target, document as Document))),
    update: async (target, changes) => decodedConflict(service.update(await user(), name, idOf(target), convertToOperationMap(withVersion(target, changes as Document)))),
    updateMany: async (filter, changes) => service.updateMany(await user(), name, filterOf(filter), convertToOperationMap(changes as Document)),
    remove: async target => service.remove(await user(), name, idOf(target)),
    removeMany: async filter => service.removeMany(await user(), name, filterOf(filter)),
    restore: async target => service.restore(await user(), name, idOf(target)),
    publish: async target => service.changeDraft(await user(), name, idOf(target), 'publish'),
    unpublish: async target => service.changeDraft(await user(), name, idOf(target), 'unpublish'),
    discardDraft: async target => service.changeDraft(await user(), name, idOf(target), 'discard'),
    restoreVersion: async (target, auditId, restore = {}) => service.restoreVersion(await user(), name, idOf(target), auditId instanceof ObjectId ? auditId.toHexString() : auditId, restore.state ?? 'after'),
    history: async (target) => {
      const document = await service.get(await user(), name, idOf(target))
      const declared = context.collections.resolve(context, name)
      if (declared?.behaviours.audit === undefined) {
        throw MongocampError.notFound(`the collection ${name} has no audit (declare it with audit: true)`)
      }
      if (document === null && !(await user()).canAdministrate(name)) {
        throw MongocampError.notFound('could not find document')
      }
      const result = await service.auditRecords({ collection: declared.definition.name, database: declared.databaseName, documentId: document?._id ?? pathIdFilter(idOf(target))._id }, { rowsPerPage: 1000, page: 1 }, 'none')
      return result.documents.map(record => plainNumbers(record) as Document)
    },
  }
}
