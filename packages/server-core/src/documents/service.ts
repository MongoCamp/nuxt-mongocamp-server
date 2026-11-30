import type { Collection, Document } from 'mongodb'
import type { AuthorizedUser } from '../auth/model'
import { pathIdFilter } from '../bson/request'
import { auditCollectionOf } from '../collections/audit'
import { collectionOf } from '../collections/names'
import type { MongocampContext } from '../context'
import type { ReadOperation } from '../events/interceptors'
import { MongocampError } from '../http/errors'
import type { CountMode, Paging, PaginationInfo } from '../http/paging'
import type { FindRequest } from './query'
import { paginatedAggregation, readOptions, readPage } from './query'
import type { ScopeOptions } from './scope'
import { readScope, readScopeParts } from './scope'

/**
 * The documents of the collections for one caller (2.4.0): what the document routes do, without HTTP — grants, the read scope
 * (`document:beforeRead`: owner, soft delete, apps), paging and counting. The routes parse the request and build the answer (Extended
 * JSON, secrets, headers); the server collection (`server.collection`) uses the same operations, so both can never differ.
 *
 * The documents come as the driver reads them (`readOptions`: numbers keep their BSON type).
 */

export interface ReadOptions extends ScopeOptions {
  /** The kind of request for the hooks of `document:beforeRead` (default by operation). */
  operation?: ReadOperation
}

export interface PageResult {
  documents: Document[]
  info: PaginationInfo
}

export class DocumentService {
  constructor(private readonly context: MongocampContext) {}

  /** The collection of a name as the routes take it (`orders`, `otherdb:orders`). */
  collection(name: string): Collection {
    return collectionOf(this.context.database, name)
  }

  /** The grant of the caller; `withDeleted` only for the administrators of the collection. */
  private require(user: AuthorizedUser, collection: string, right: 'read' | 'write' | 'administrate', options: ScopeOptions = {}): void {
    this.context.auth.requireRight(user, collection, right)
    if (options.withDeleted === true && !user.canAdministrate(collection)) {
      throw MongocampError.forbidden('withDeleted needs the administrate grant of the collection')
    }
  }

  /** The filter with the read scope of the caller. */
  scope(user: AuthorizedUser, collection: string, filter: Document, operation: ReadOperation, options: ScopeOptions = {}): Promise<Document> {
    return readScope(this.context, user, collection, filter, operation, options)
  }

  /** A page of documents (list, find, search). */
  async page(user: AuthorizedUser, collection: string, request: FindRequest, paging: Paging, count: CountMode = 'exact', options: ReadOptions = {}): Promise<PageResult> {
    this.require(user, collection, 'read', options)
    const filter = await this.scope(user, collection, request.filter, options.operation ?? 'list', options)
    return readPage(this.collection(collection), { ...request, filter }, paging, count)
  }

  /** The number of documents of a filter. */
  async count(user: AuthorizedUser, collection: string, filter: Document, options: ReadOptions = {}): Promise<number> {
    this.require(user, collection, 'read', options)
    return this.collection(collection).countDocuments(await this.scope(user, collection, filter, 'count', options))
  }

  /** One document by the id of the path (any type of id), `null` when it is missing or not in the scope of the caller. */
  async get(user: AuthorizedUser, collection: string, id: string, options: ReadOptions = {}): Promise<Document | null> {
    this.require(user, collection, 'read', options)
    return this.collection(collection).findOne(await this.scope(user, collection, pathIdFilter(id), 'get', options), readOptions)
  }

  /** The filter of an export with the scope, and the scope alone (for the column sample of a csv export). */
  async exportFilter(user: AuthorizedUser, collection: string, filter: Document, options: ReadOptions = {}): Promise<{ filter: Document, scope: Document }> {
    this.require(user, collection, 'read', options)
    return readScopeParts(this.context, user, collection, filter, 'export', options)
  }

  /** The distinct values of a field, as aggregation results `{ _id, field }`. */
  async distinct(user: AuthorizedUser, collection: string, field: string, paging: Paging, count: CountMode = 'exact', options: ReadOptions = {}): Promise<PageResult> {
    this.require(user, collection, 'read', options)
    const scoped = await this.scope(user, collection, {}, 'distinct', options)
    const path = `$${field}`
    const pipeline: Document[] = [...(Object.keys(scoped).length > 0 ? [{ $match: scoped }] : []), { $group: { _id: path, field: { $first: path } } }]
    return paginatedAggregation(this.collection(collection), pipeline, true, paging, count)
  }

  /**
   * An aggregation: `prefix` (the client's filter, the unset of secrets) and the stages of the client, after the scope of the caller as
   * first `$match`. The checks of the pipeline (denied stages) are the route's.
   */
  async aggregate(user: AuthorizedUser, collection: string, prefix: Document[], stages: Document[], allowDiskUse: boolean, paging: Paging, count: CountMode = 'exact', options: ReadOptions = {}): Promise<PageResult> {
    this.require(user, collection, 'read', options)
    const scoped = await this.scope(user, collection, {}, 'aggregate', options)
    const pipeline = [...(Object.keys(scoped).length > 0 ? [{ $match: scoped }] : []), ...prefix, ...stages]
    return paginatedAggregation(this.collection(collection), pipeline, allowDiskUse, paging, count)
  }

  /** The audit records of a filter (a document or the collection), newest first. */
  async auditRecords(filter: Document, paging: Paging, count: CountMode = 'exact'): Promise<PageResult> {
    return readPage(auditCollectionOf(this.context) as unknown as Collection, { filter, sort: { at: -1, _id: -1 }, projection: {} }, paging, count)
  }
}
