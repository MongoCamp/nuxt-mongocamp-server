import type { ClientSession, Collection, Document, UpdateResult } from 'mongodb'
import { BSON, MongoBulkWriteError, ObjectId } from 'mongodb'
import type { Schemas } from '../api-types'
import type { AuthorizedUser } from '../auth/model'
import { actingIdentity, actingUser } from '../auth/model'
import { convertIdValue, pathIdFilter } from '../bson/request'
import { idToString } from '../bson/response'
import { auditCollectionOf } from '../collections/audit'
import { collectionOf, databaseOf, parseCollectionName } from '../collections/names'
import type { ResolvedRef } from '../collections/refs'
import { MaxExpandDepth, MaxExpands } from '../collections/refs'
import { restoreUpdate } from '../collections/soft-delete'
import type { MongocampContext } from '../context'
import type { DraftAction, InterceptorBase, InterceptorName, ReadOperation, WriteInterceptorPayloads } from '../events/interceptors'
import { removeInternalNames } from '../http/database-errors'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { ConfigKeys } from '../config/definitions'
import type { ImportState } from './import'
import { importStream } from './import'
import type { CountMode, Paging, PaginationInfo } from '../http/paging'
import { limitPaging } from '../http/paging'
import { checkDeniedFilterOperators } from './pipeline-guard'
import { fieldNameIssues, refuseFieldNames, updateFieldNameIssues } from './field-names'
import { getPath, setPath } from '../collections/protect'
import { evaluateRule } from '../collections/access'
import { fileScope } from '../gridfs/declarations'
import { bucketOf, fileInformation, filesCollection } from '../gridfs/files'
import { createLink } from '../gridfs/links'
import { DraftFields, DraftPaths, workingCopy } from '../collections/drafts'
import type { FindRequest } from './query'
import { paginatedAggregation, readOptions, readPage } from './query'
import type { ScopeOptions } from './scope'
import { combineScopes, readScope, readScopeParts } from './scope'
import { secretFieldsOf, withoutSecrets } from './secrets'
import { hiddenPaths, overlaps, refuseHiddenReferences, withoutHidden } from './field-access'
import { withSession } from './session'
import type { EventName, MongocampEvents } from '../events/bus'

/**
 * The documents of the collections for one caller (2.4.0): what the document routes do, without HTTP — grants, the read scope
 * (`document:beforeRead`: owner, soft delete, apps), paging and counting. The routes parse the request and build the answer (Extended
 * JSON, secrets, headers); the server collection (`server.collection`) uses the same operations, so both can never differ.
 *
 * The documents come as the driver reads them (`readOptions`: numbers keep their BSON type).
 */

/** At most this many documents are read as old values of an event (`document:update`, `document:delete`). */
export const MaxOldValues = 10_000

function requireMatched(count: number): void {
  if (count === 0) {
    throw MongocampError.notFound('could not find document')
  }
}

/** The ids of the answer of a change of one document: the id of the path when it was modified, else the id of an upsert. */
export function updateResponse(result: UpdateResult, pathId?: string): Schemas['UpdateResponse'] {
  let ids: string[] = []
  if (pathId !== undefined && result.modifiedCount === 1 && (result.upsertedId === null || result.upsertedId === undefined)) {
    ids = [idToString(convertIdValue(pathId))]
  }
  else if (result.upsertedId !== null && result.upsertedId !== undefined) {
    ids = [idToString(result.upsertedId)]
  }
  return { wasAcknowledged: result.acknowledged, upsertedIds: ids, modifiedCount: result.modifiedCount, matchedCount: result.matchedCount }
}

/** Whether two `_id` values are the same BSON value (canonical Extended JSON), e.g. the `_id` of a body before and after the interceptors. */
function sameId(before: unknown, after: unknown): boolean {
  if (before === after) {
    return true
  }
  if (before === undefined || after === undefined) {
    return false
  }
  return BSON.EJSON.stringify({ id: before }, { relaxed: false }) === BSON.EJSON.stringify({ id: after }, { relaxed: false })
}

interface WriteErrorLike {
  index: number
  code: number
  errmsg?: string
  message?: string
}

function writeErrorsOf(error: MongoBulkWriteError): WriteErrorLike[] {
  const errors = error.writeErrors as unknown
  return (Array.isArray(errors) ? errors : errors ? [errors] : []) as WriteErrorLike[]
}

export interface ReadOptions extends ScopeOptions {
  /** The kind of request for the hooks of `document:beforeRead` (default by operation). */
  operation?: ReadOperation | undefined
  /** References to expand (2.4.0): declared ref fields of the collection, at most `MaxExpands`. */
  expand?: readonly string[] | undefined
  /** Full-text search (2.10.0, collections declared with `search`): the words; sorted by relevance unless a sort is given. */
  q?: string | undefined
}

/** The value at a dot path. */
function valueAt(document: Document, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Document)[key] : undefined), document)
}

/** A copy of the document with the value at a dot path replaced (the objects along the path are copied, the rest is shared). */
function withValueAt(document: Document, path: string, value: unknown): Document {
  const [head, ...rest] = path.split('.') as [string, ...string[]]
  if (rest.length === 0) {
    return { ...document, [head]: value }
  }
  const inner = document[head]
  if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) {
    return document
  }
  return { ...document, [head]: withValueAt(inner as Document, rest.join('.'), value) }
}

/** The key of an id for a map: the canonical Extended JSON (an ObjectId and its hex text are different ids). */
function idKey(id: unknown): string {
  return BSON.EJSON.stringify({ id }, { relaxed: false })
}

/** A reference to expand (2.10.0): with the references of its target to expand too (`customerId.companyId`). */
export interface ExpandRef extends ResolvedRef {
  children?: ExpandRef[]
}

/** What a write of the service itself carries to the hooks and events (2.11.0): a restore from the audit, a change of drafts. */
export interface InternalWrite {
  /** The `_id` of the audit record the document is put back from. */
  restoredFrom?: unknown
  draft?: DraftAction
}

/** The hidden paths without the working copy, for the reads of editors (`drafts=true`). */
function withoutDraftPaths(hidden: string[], drafts: { scope?: Document } | undefined): string[] {
  return drafts === undefined ? hidden : hidden.filter(path => !DraftPaths.includes(path))
}

export interface PageResult {
  documents: Document[]
  info: PaginationInfo
}

/**
 * A document service bound to a session (2.10.0, transactions): every driver call runs in `session`, and the events of the writes are
 * handed to `defer` instead of being published (the transaction publishes them after the commit, an aborted one never).
 */
export interface SessionBinding {
  session: ClientSession
  /** 3.0.0: with the name and payload of the event, for the outbox of the transaction (`events/outbox.ts`). */
  defer: (publish: () => void, event: { name: EventName, payload: unknown }) => void
}

export class DocumentService {
  constructor(private readonly context: MongocampContext, private readonly binding?: SessionBinding) {}

  /** The same service with every read and write in a session (2.10.0); the service itself is unchanged. */
  withSession(binding: SessionBinding): DocumentService {
    return new DocumentService(this.context, binding)
  }

  /** The session of a bound service (2.10.0), undefined otherwise. */
  get session(): ClientSession | undefined {
    return this.binding?.session
  }

  /** The collection of a name as the routes take it (`orders`, `otherdb:orders`); in the session of a bound service. */
  collection(name: string): Collection {
    const collection = collectionOf(this.context.database, name)
    return this.binding === undefined ? collection : withSession(collection, this.binding.session)
  }

  /** Publishes an event, or hands it to the transaction of a bound service (published after the commit). */
  private publish<N extends EventName>(name: N, payload: MongocampEvents[N]): void {
    if (this.binding === undefined) {
      this.context.events.publish(name, payload)
    }
    else {
      this.binding.defer(() => this.context.events.publish(name, payload), { name, payload })
    }
  }

  /** The grant of the caller; `withDeleted` only for the administrators of the collection. */
  private require(user: AuthorizedUser, collection: string, right: 'read' | 'write' | 'administrate', options: ScopeOptions = {}): void {
    this.context.auth.requireRight(user, collection, right)
    this.requireFilesCollection(user, collection)
    if (options.withDeleted === true && !user.acting.canAdministrate(collection)) {
      throw MongocampError.forbidden('withDeleted needs the administrate grant of the collection')
    }
  }

  /**
   * 3.0.0 (security review M1): the `.files` / `.chunks` collections of a declared bucket with `owner` or `access` are read and written by
   * the bucket routes (with the rules of the files); through the document routes only with the administrate right.
   */
  private requireFilesCollection(user: AuthorizedUser, collection: string): void {
    const suffix = ['.files', '.chunks'].find(entry => collection.endsWith(entry))
    // 3.1.1: under X-AUTH-ACT-AS the user acted for decides
    if (suffix === undefined || user.acting.isAdmin) {
      return
    }
    const declared = (this.context.buckets as typeof this.context.buckets | undefined)?.resolve(this.context, collection.slice(0, -suffix.length))
    if (declared !== undefined && (declared.ownerField !== undefined || declared.access !== undefined) && !user.acting.canAdministrate(collection)) {
      throw MongocampError.forbidden(`the files of the bucket ${collection.slice(0, -suffix.length)} have owner or access rules: use the bucket routes`, ErrorCodes.accessDenied)
    }
  }

  /** The paging of a read with `rowsPerPage` at most `PAGING_MAX_ROWS` (2.5.0, 0: no limit); the page headers show the rows used. */
  private limited(paging: Paging): Paging {
    return limitPaging(paging, this.context.config.number(ConfigKeys.PagingMaxRows))
  }

  /** Refuses filters, projections and updates of the caller with an operator of `FILTER_OPERATORS_DENIED` (2.5.0). */
  private checkOperators(...values: unknown[]): void {
    checkDeniedFilterOperators(values, this.context.config.list(ConfigKeys.FilterOperatorsDenied))
  }

  /** 3.2.0: whether the field names of the writes are checked (`DOCUMENTS_CHECK_FIELD_NAMES`; `checkFieldNames` of a declaration wins). */
  private checksFieldNames(collection: string): boolean {
    return this.context.collections.resolve(this.context, collection)?.definition.checkFieldNames ?? this.context.config.boolean(ConfigKeys.DocumentsCheckFieldNames)
  }

  /** 3.2.0: 400 for documents with field names that start with `$` or contain `.` at the top level (`[3].a.b` for the 4th of several). */
  private checkFieldNames(collection: string, documents: Document[], several: boolean): void {
    if (this.checksFieldNames(collection)) {
      refuseFieldNames(documents.flatMap((document, index) => fieldNameIssues(document, several ? `[${index}]` : '')))
    }
  }

  /**
   * The paths of the collection the caller may not read (2.10.0, field rules); 403 when one of `references` (filter, sort, projection of
   * the caller) uses one of them. Empty without field rules.
   */
  async hidden(user: AuthorizedUser, collection: string, ...references: unknown[]): Promise<string[]> {
    const hidden = await hiddenPaths(this.context, user, collection)
    refuseHiddenReferences(hidden, ...references)
    return hidden
  }

  /** The `$text` condition of `q` (2.10.0); 400 for a collection without `search`. Undefined without `q`. */
  private textSearch(collection: string, q: string | undefined, hidden: readonly string[]): Document | undefined {
    if (q === undefined || q.trim() === '') {
      return undefined
    }
    const search = this.context.collections.resolve(this.context, collection)?.behaviours.search
    if (search === undefined) {
      throw MongocampError.badRequest(`the collection ${collection} has no full-text search (declare it with search: [...fields])`)
    }
    // 3.0.0 (security review L3): $text matches every field of the index, also one the caller may not read
    const unreadable = Object.keys(search.fields).find(field => hidden.some(path => overlaps(field, path)))
    if (unreadable !== undefined) {
      throw MongocampError.forbidden(`q searches the field ${unreadable}, which is not readable for this user`, ErrorCodes.accessDenied)
    }
    return { $text: { $search: q.trim() } }
  }

  /**
   * The working copies of a read (2.11.0, `drafts=true`): only for a collection with `drafts` and a caller with the write grant who
   * passes `drafts.readers` (default the `update` access rule; a filter of it narrows the read). Undefined without `drafts`.
   */
  private async draftsRead(user: AuthorizedUser, collection: string, options: ReadOptions): Promise<{ scope?: Document } | undefined> {
    if (options.drafts !== true) {
      return undefined
    }
    const declared = this.context.collections.resolve(this.context, collection)
    if (declared?.behaviours.drafts === undefined) {
      throw MongocampError.badRequest(`the collection ${collection} has no drafts (declare it with drafts: true)`)
    }
    if (!user.canWrite(collection)) {
      throw MongocampError.forbidden('drafts=true needs the write grant of the collection', ErrorCodes.accessDenied)
    }
    const identity = actingIdentity(user)
    if (identity.isAdmin && (declared.access?.adminBypass ?? true)) {
      return {}
    }
    const decision = await evaluateRule(declared.behaviours.drafts.readers ?? declared.access?.rules.update, { user: identity.user, isAdmin: identity.isAdmin, collectionName: collection, operation: 'update' })
    if (!decision.allowed) {
      throw MongocampError.forbidden(`the rules of the collection ${collection} do not allow reading drafts for this user`, ErrorCodes.accessDenied)
    }
    return decision.scope !== undefined ? { scope: decision.scope } : {}
  }

  scope(user: AuthorizedUser, collection: string, filter: Document, operation: ReadOperation, options: ScopeOptions = {}): Promise<Document> {
    return readScope(this.context, user, collection, filter, operation, options)
  }

  /**
   * The declared references of `fields` (2.4.0); 400 for a name that is no reference of the collection and for more than `MaxExpands`.
   * Checked before anything is read. 2.10.0: a path through references (`customerId.companyId`, at most `MaxExpandDepth` levels) expands
   * the reference of the target too; `MaxExpands` counts the references of all levels.
   */
  refs(collection: string, fields: readonly string[] | undefined): ExpandRef[] {
    const names = [...new Set((fields ?? []).map(field => field.trim()).filter(field => field !== ''))]
    if (names.length === 0) {
      return []
    }
    if (names.length > MaxExpands) {
      throw MongocampError.badRequest(`expand takes at most ${MaxExpands} references, got ${names.length}`)
    }
    const counted = { count: 0 }
    return this.resolveExpand(collection, names, 1, counted)
  }

  private resolveExpand(collection: string, names: readonly string[], depth: number, counted: { count: number }): ExpandRef[] {
    if (depth > MaxExpandDepth) {
      throw MongocampError.badRequest(`expand goes at most ${MaxExpandDepth} references deep`)
    }
    const declared = this.context.collections.resolve(this.context, collection)?.refs ?? []
    const heads = new Map<string, { ref: ResolvedRef, nested: string[] }>()
    for (const name of names) {
      // the reference itself, else the longest reference the path goes through
      const ref = declared.find(entry => entry.field === name)
        ?? declared.filter(entry => name.startsWith(`${entry.field}.`)).sort((a, b) => b.field.length - a.field.length)[0]
      if (ref === undefined) {
        const known = declared.length > 0 ? `the references are ${declared.map(entry => entry.field).join(', ')}` : 'it declares no references (refs)'
        throw MongocampError.badRequest(`expand: ${name} is no reference of the collection ${collection}, ${known}`)
      }
      const head = heads.get(ref.field) ?? { ref, nested: [] }
      heads.set(ref.field, head)
      if (name !== ref.field) {
        head.nested.push(name.slice(ref.field.length + 1))
      }
    }
    return [...heads.values()].map(({ ref, nested }) => {
      counted.count += 1
      if (counted.count > MaxExpands) {
        throw MongocampError.badRequest(`expand takes at most ${MaxExpands} references over all levels`)
      }
      if (nested.length > 0 && ref.bucket !== undefined) {
        throw MongocampError.badRequest(`expand: ${ref.field} is a file reference, it has no references to expand`)
      }
      return nested.length > 0 ? { ...ref, children: this.resolveExpand(ref.collection, nested, depth + 1, counted) } : ref
    })
  }

  /**
   * Replaces the references of the documents by the documents they point to (2.4.0). Each target is read once per reference (`$in` of the
   * ids) with the grant and the read scope of the **target** for the same user, without its secret fields: a reference the user cannot
   * read directly becomes `null` (an array leaves it out), so an expansion never shows more than a direct read.
   */
  async expand(user: AuthorizedUser, documents: Document[], refs: readonly ExpandRef[]): Promise<Document[]> {
    let result = documents
    for (const ref of refs) {
      if (result.length === 0) {
        break
      }
      const ids = new Map<string, unknown>()
      for (const document of result) {
        const value = valueAt(document, ref.field)
        for (const id of Array.isArray(value) ? value : [value]) {
          if (id !== undefined && id !== null) {
            ids.set(idKey(id), id)
          }
        }
      }
      const found = new Map<string, Document>()
      if (ref.bucket !== undefined) {
        // 2.11.0: a file reference, read with the bucket grant and the rules of a declared bucket
        if (ids.size > 0 && user.hasBucketRight(ref.bucket, 'read')) {
          for (const file of await this.expandFiles(user, ref.bucket, [...ids.values()])) {
            found.set(idKey(file.id), file.info)
          }
        }
      }
      else if (ids.size > 0 && user.canRead(ref.collection)) {
        const filter = await this.scope(user, ref.collection, { _id: { $in: [...ids.values()] } }, 'expand')
        const secrets = secretFieldsOf(this.context.database, ref.collection)
        // 2.10.0: the fields of the target the user may not read
        const hidden = await hiddenPaths(this.context, user, ref.collection)
        const targets = (await this.collection(ref.collection).find(filter, readOptions).toArray()).map(target => withoutHidden(withoutSecrets(target, secrets), hidden))
        // 2.10.0: the references of the targets (customerId.companyId), with the grants and scope of their collections
        const expanded = ref.children !== undefined && ref.children.length > 0 ? await this.expand(user, targets, ref.children) : targets
        for (const target of expanded) {
          found.set(idKey(target._id), target)
        }
      }
      result = result.map((document) => {
        const value = valueAt(document, ref.field)
        if (value === undefined) {
          return document
        }
        const expanded = Array.isArray(value)
          ? value.map(id => found.get(idKey(id))).filter(target => target !== undefined)
          : value === null ? null : found.get(idKey(value)) ?? null
        return withValueAt(document, ref.field, expanded)
      })
    }
    return result
  }

  /** The files of a file reference the caller may read (2.11.0), as file information with a signed link when the bucket declares one. */
  private async expandFiles(user: AuthorizedUser, bucketName: string, ids: unknown[]): Promise<Array<{ id: unknown, info: Document }>> {
    const bucket = bucketOf(this.context.database, bucketName)
    const declared = this.context.buckets.resolve(this.context, bucketName)
    const scope = await fileScope(declared, user, bucketName, 'read').catch(() => undefined)
    if (scope === undefined) {
      return []
    }
    const filter = combineScopes({ _id: { $in: ids } }, [scope])
    const files = await filesCollection(bucket).find(filter, { ...readOptions, ...(this.binding !== undefined ? { session: this.binding.session } : {}) }).toArray()
    const seconds = declared?.definition.expandLinkSeconds
    return Promise.all(files.map(async (file) => {
      const info: Document = { ...fileInformation(file) }
      if (seconds !== undefined) {
        info.link = (await createLink(this.context, bucket, bucketName, file._id as ObjectId, seconds)).url
      }
      return { id: file._id, info }
    }))
  }

  /** A page of documents (list, find, search), with the references of `options.expand` expanded. */
  async page(user: AuthorizedUser, collection: string, request: FindRequest, paging: Paging, count: CountMode = 'exact', options: ReadOptions = {}): Promise<PageResult> {
    this.require(user, collection, 'read', options)
    this.checkOperators(request.filter, request.projection)
    const refs = this.refs(collection, options.expand)
    const drafts = await this.draftsRead(user, collection, options)
    const hidden = withoutDraftPaths(await this.hidden(user, collection, request.filter, request.sort, request.projection), drafts)
    const text = this.textSearch(collection, options.q, hidden)
    const conditions = [...(text !== undefined ? [text] : []), ...(drafts?.scope !== undefined ? [drafts.scope] : [])]
    const filter = await this.scope(user, collection, conditions.length === 0 ? request.filter : combineScopes(request.filter, conditions), options.operation ?? 'list', options)
    // 2.10.0: the best matches first, unless the client sorts (cursor paging needs a sort of fields)
    const sort = text !== undefined && Object.keys(request.sort).length === 0 && paging.after === undefined ? { score: { $meta: 'textScore' } } : request.sort
    const read = await readPage(this.collection(collection), { ...request, filter, sort }, this.limited(paging), count)
    const merged = drafts !== undefined ? { ...read, documents: read.documents.map(document => this.workingCopy(collection, document)) } : read
    const page = hidden.length > 0 ? { ...merged, documents: merged.documents.map(document => withoutHidden(document, hidden)) } : merged
    return refs.length > 0 ? { ...page, documents: await this.expand(user, page.documents, refs) } : page
  }

  /** The number of documents of a filter. */
  async count(user: AuthorizedUser, collection: string, filter: Document, options: ReadOptions = {}): Promise<number> {
    this.require(user, collection, 'read', options)
    this.checkOperators(filter)
    const hidden = await this.hidden(user, collection, filter)
    const drafts = await this.draftsRead(user, collection, options)
    const text = this.textSearch(collection, options.q, hidden)
    const conditions = [...(text !== undefined ? [text] : []), ...(drafts?.scope !== undefined ? [drafts.scope] : [])]
    return this.collection(collection).countDocuments(await this.scope(user, collection, conditions.length === 0 ? filter : combineScopes(filter, conditions), 'count', options))
  }

  /** One document by the id of the path (any type of id), `null` when it is missing or not in the scope of the caller. */
  async get(user: AuthorizedUser, collection: string, id: string, options: ReadOptions = {}): Promise<Document | null> {
    this.require(user, collection, 'read', options)
    const refs = this.refs(collection, options.expand)
    const drafts = await this.draftsRead(user, collection, options)
    const hidden = withoutDraftPaths(await this.hidden(user, collection), drafts)
    const target = drafts?.scope !== undefined ? combineScopes(pathIdFilter(id), [drafts.scope]) : pathIdFilter(id)
    const stored = await this.collection(collection).findOne(await this.scope(user, collection, target, 'get', options), readOptions)
    const document = stored === null ? null : withoutHidden(drafts !== undefined ? this.workingCopy(collection, stored) : stored, hidden)
    return document !== null && refs.length > 0 ? (await this.expand(user, [document], refs))[0]! : document
  }

  /** The filter of an export with the scope, and the scope alone (for the column sample of a csv export). */
  async exportFilter(user: AuthorizedUser, collection: string, filter: Document, options: ReadOptions = {}, query: { sort?: unknown, projection?: unknown } = {}): Promise<{ filter: Document, scope: Document, hidden: string[] }> {
    this.require(user, collection, 'read', options)
    this.checkOperators(filter)
    const hidden = await this.hidden(user, collection, filter, query.sort, query.projection)
    return { ...await readScopeParts(this.context, user, collection, filter, 'export', options), hidden }
  }

  /** The distinct values of a field, as aggregation results `{ _id, field }`. */
  async distinct(user: AuthorizedUser, collection: string, field: string, paging: Paging, count: CountMode = 'exact', options: ReadOptions = {}): Promise<PageResult> {
    this.require(user, collection, 'read', options)
    // 3.0.0 (security review H2): a field path, never an expression (`$ROOT` would group whole documents)
    if (field.trim() === '' || field.split('.').some(segment => segment === '' || segment.startsWith('$'))) {
      throw MongocampError.badRequest(`distinct needs a field name or a dot path without empty parts or "$": ${field}`)
    }
    const hidden = await this.hidden(user, collection)
    if (hidden.some(path => overlaps(field, path))) {
      throw MongocampError.forbidden(`the field ${field} is not readable for this user`, ErrorCodes.accessDenied)
    }
    const scoped = await this.scope(user, collection, {}, 'distinct', options)
    const path = `$${field}`
    const pipeline: Document[] = [...(Object.keys(scoped).length > 0 ? [{ $match: scoped }] : []), ...(hidden.length > 0 ? [{ $unset: hidden }] : []), { $group: { _id: path, field: { $first: path } } }]
    return paginatedAggregation(this.collection(collection), pipeline, true, this.limited(paging), count)
  }

  /**
   * An aggregation: `prefix` (the client's filter, the unset of secrets) and the stages of the client, after the scope of the caller as
   * first `$match`. The checks of the pipeline (denied stages) are the route's.
   */
  async aggregate(user: AuthorizedUser, collection: string, prefix: Document[], stages: Document[], allowDiskUse: boolean, paging: Paging, count: CountMode = 'exact', options: ReadOptions = {}): Promise<PageResult> {
    this.require(user, collection, 'read', options)
    const hidden = await this.hidden(user, collection)
    const scoped = await this.scope(user, collection, {}, 'aggregate', options)
    // 3.0.0 (security review H3): the collections that $lookup / $unionWith read get the same scope, hidden fields and secrets
    const guarded = await this.guardStages(user, collection, stages) as Document[]
    // 2.10.0: the fields the user may not read are gone before the first stage of the client (also its filter cannot see them)
    const pipeline = [...(Object.keys(scoped).length > 0 ? [{ $match: scoped }] : []), ...(hidden.length > 0 ? [{ $unset: hidden }] : []), ...prefix, ...guarded]
    return paginatedAggregation(this.collection(collection), pipeline, allowDiskUse, this.limited(paging), count)
  }

  /**
   * The restriction of a collection that a stage reads (3.0.0): its read scope (owner, tenant, access rules, soft delete, drafts) and the
   * fields the caller may not read (field rules, drafts, the secrets of the users collection). Undefined when nothing applies.
   */
  private async restriction(user: AuthorizedUser, collection: string, target: string): Promise<Document[] | undefined> {
    const separator = collection.indexOf(':')
    const full = separator >= 0 ? `${collection.slice(0, separator + 1)}${target}` : target
    const scoped = await this.scope(user, full, {}, 'aggregate')
    const unset = [...await hiddenPaths(this.context, user, full), ...secretFieldsOf(this.context.database, full)]
    const stages: Document[] = [...(Object.keys(scoped).length > 0 ? [{ $match: scoped }] : []), ...(unset.length > 0 ? [{ $unset: unset }] : [])]
    return stages.length > 0 ? stages : undefined
  }

  /**
   * Whether the caller reads or writes only a part of a collection (3.0.0, security review M2): a read scope, hidden fields, or a declared
   * behaviour that limits writes (owner, tenant, access rules, soft delete, drafts). Copy and clear of such a collection need administrate.
   */
  async restricted(user: AuthorizedUser, collection: string): Promise<boolean> {
    // 3.1.1: under X-AUTH-ACT-AS the user acted for decides
    if (user.acting.isAdmin) {
      return false
    }
    const behaviours = this.context.collections.resolve(this.context, collection)?.behaviours
    if (behaviours !== undefined && (behaviours.owner !== undefined || behaviours.tenant !== undefined || behaviours.softDelete !== undefined || behaviours.drafts !== undefined)) {
      return true
    }
    if (this.context.collections.resolve(this.context, collection)?.access !== undefined) {
      return true
    }
    return await this.restriction(user, collection, parseCollectionName(collection).name) !== undefined
  }

  /** Puts the restriction of the read collection in front of the pipeline of every $lookup / $unionWith; refuses $graphLookup there. */
  private async guardStages(user: AuthorizedUser, collection: string, value: unknown): Promise<unknown> {
    if (Array.isArray(value)) {
      return Promise.all(value.map(entry => this.guardStages(user, collection, entry)))
    }
    if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
      return value
    }
    const result: Document = {}
    for (const [key, raw] of Object.entries(value as Document)) {
      let entry = await this.guardStages(user, collection, raw)
      if (key === '$lookup' && entry !== null && typeof entry === 'object' && typeof (entry as Document).from === 'string') {
        const lookup = entry as Document
        const restriction = await this.restriction(user, collection, lookup.from as string)
        if (restriction !== undefined) {
          entry = { ...lookup, pipeline: [...restriction, ...(Array.isArray(lookup.pipeline) ? lookup.pipeline : [])] }
        }
      }
      else if (key === '$unionWith') {
        const union = typeof entry === 'string' ? { coll: entry } : entry as Document
        const restriction = typeof union.coll === 'string' ? await this.restriction(user, collection, union.coll) : undefined
        if (restriction !== undefined) {
          entry = { ...union, pipeline: [...restriction, ...(Array.isArray(union.pipeline) ? union.pipeline : [])] }
        }
      }
      else if (key === '$graphLookup' && entry !== null && typeof entry === 'object' && typeof (entry as Document).from === 'string') {
        if (await this.restriction(user, collection, (entry as Document).from as string) !== undefined) {
          throw MongocampError.forbidden(`$graphLookup cannot read ${String((entry as Document).from)}: it has a read scope or fields this user may not read`, ErrorCodes.forbiddenCollectionInStage)
        }
      }
      result[key] = entry
    }
    return result
  }

  // ----- writes -----

  /**
   * Runs the before-hooks of a write (after auth and decoding, before the old values are read and the write is done) and answers the
   * payload with their changes. A hook that refuses the write throws.
   */
  private intercept<N extends InterceptorName>(name: N, user: AuthorizedUser, collection: string, fields: Omit<WriteInterceptorPayloads[N], keyof InterceptorBase>): Promise<WriteInterceptorPayloads[N]> {
    const { interceptors, database } = this.context
    if (!interceptors.has(name)) {
      return Promise.resolve({ ...actingIdentity(user), collectionName: collection, databaseName: '', ...fields } as WriteInterceptorPayloads[N])
    }
    const databaseName = databaseOf(database, parseCollectionName(collection)).databaseName
    const session = this.binding !== undefined ? { session: this.binding.session } : {}
    return interceptors.run(name, { ...actingIdentity(user), collectionName: collection, databaseName, ...session, ...fields } as WriteInterceptorPayloads[N])
  }

  /**
   * The insert hooks: they may change the documents, but not their number (the errors of an insert and of an import name the documents by
   * their position). A hook that does not want a document refuses the write.
   */
  private async interceptInsert(user: AuthorizedUser, collection: string, documents: Document[], source: 'insert' | 'insertMany' | 'import', lines?: number[]) {
    // the hooks may change the array in place: its length is taken before
    const count = documents.length
    const payload = await this.intercept('document:beforeInsert', user, collection, lines !== undefined ? { documents, source, lines } : { documents, source })
    if (payload.documents.length !== count) {
      throw new Error(`a document:beforeInsert interceptor changed the number of documents from ${count} to ${payload.documents.length}`)
    }
    return payload
  }

  /** The documents before a change, read only when a listener waits for them; at most `MaxOldValues`. */
  private async oldValues(name: 'document:update' | 'document:delete', collection: string, filter: Document): Promise<Record<string, unknown>[]> {
    if (!this.context.events.has(name, collection)) {
      return []
    }
    // plain driver documents (numbers promoted) for the listeners in code
    return this.collection(collection).find(filter).limit(MaxOldValues).toArray()
  }

  /** Deletes the documents of the filter, or applies the update of a before-hook instead (soft delete); answers the number of documents. */
  private async deleteOrInstead(collection: string, filter: Document, many: boolean, instead: { update: Document } | undefined): Promise<{ acknowledged: boolean, count: number }> {
    const target = this.collection(collection)
    if (instead !== undefined) {
      const result = many ? await target.updateMany(filter, instead.update) : await target.updateOne(filter, instead.update)
      return { acknowledged: result.acknowledged, count: result.matchedCount }
    }
    const result = many ? await target.deleteMany(filter) : await target.deleteOne(filter)
    return { acknowledged: result.acknowledged, count: result.deletedCount }
  }

  private inserted(user: AuthorizedUser, collection: string, response: Schemas['InsertResponse'], documents?: Document[], internal: InternalWrite = {}): Schemas['InsertResponse'] {
    this.publish('document:create', { ...actingUser(user), collectionName: collection, insertResponse: response, ...(documents !== undefined ? { documents } : {}), ...(internal.restoredFrom !== undefined ? { restoredFrom: internal.restoredFrom } : {}) })
    return response
  }

  private updated(user: AuthorizedUser, collection: string, response: Schemas['UpdateResponse'], old: Record<string, unknown>[], source: 'replace' | 'update' | 'updateMany', internal: InternalWrite = {}): Schemas['UpdateResponse'] {
    this.publish('document:update', {
      ...actingUser(user),
      collectionName: collection,
      updateResponse: response,
      oldValues: old,
      source,
      ...(internal.restoredFrom !== undefined ? { restoredFrom: internal.restoredFrom } : {}),
      ...(internal.draft !== undefined ? { draft: internal.draft } : {}),
    })
    return response
  }

  private deleted(user: AuthorizedUser, collection: string, response: Schemas['DeleteResponse'], old: Record<string, unknown>[], softDeleted: boolean): Schemas['DeleteResponse'] {
    this.publish('document:delete', { ...actingUser(user), collectionName: collection, deleteResponse: response, oldValues: old, ...(softDeleted ? { softDeleted } : {}) })
    return response
  }

  /** Inserts one document (decoded). */
  async insert(user: AuthorizedUser, collection: string, document: Document, internal: InternalWrite = {}): Promise<Schemas['InsertResponse']> {
    this.require(user, collection, 'write')
    if (internal.restoredFrom === undefined && internal.draft === undefined) {
      this.checkFieldNames(collection, [document], false)
    }
    const { documents } = await this.interceptInsert(user, collection, [document], 'insert')
    const result = await this.collection(collection).insertOne(documents[0]!)
    return this.inserted(user, collection, { wasAcknowledged: result.acknowledged, insertedIds: [idToString(result.insertedId)] }, documents, internal)
  }

  /** Inserts documents; `ordered: false` stores the ones that can be stored and reports the others in `errors`. */
  async insertMany(user: AuthorizedUser, collection: string, input: Document[], ordered = true): Promise<Schemas['InsertResponse']> {
    this.require(user, collection, 'write')
    this.checkFieldNames(collection, input, true)
    const { documents } = await this.interceptInsert(user, collection, input, 'insertMany')
    const target = this.collection(collection)
    if (ordered) {
      const result = await target.insertMany(documents)
      const ids = Object.keys(result.insertedIds).map(Number).sort((a, b) => a - b).map(index => idToString(result.insertedIds[index]))
      return this.inserted(user, collection, { wasAcknowledged: result.acknowledged, insertedIds: ids, insertedCount: ids.length, errors: [] }, documents)
    }
    // the ids are set here, the database does not report the ids of the documents that were stored when others failed
    const withIds: Document[] = documents.map(document => ('_id' in document ? document : { ...document, _id: new ObjectId() }))
    try {
      await target.insertMany(withIds, { ordered: false })
      const ids = withIds.map(document => idToString(document._id))
      return this.inserted(user, collection, { wasAcknowledged: true, insertedIds: ids, insertedCount: ids.length, errors: [] }, withIds)
    }
    catch (error) {
      if (!(error instanceof MongoBulkWriteError) || writeErrorsOf(error).length === 0) {
        throw error
      }
      const errors = writeErrorsOf(error)
        .map(writeError => ({ index: Number(writeError.index), code: Number(writeError.code), message: removeInternalNames(writeError.errmsg ?? writeError.message ?? '') }))
        .sort((a, b) => a.index - b.index)
      const failed = new Set(errors.map(entry => entry.index))
      const ids = withIds.filter((_, index) => !failed.has(index)).map(document => idToString(document._id))
      return this.inserted(user, collection, { wasAcknowledged: true, insertedIds: ids, insertedCount: ids.length, errors }, withIds.filter((_, index) => !failed.has(index)))
    }
  }

  /** Imports the lines of a body stream (all or nothing); the hooks see the valid documents of each batch. */
  async import(user: AuthorizedUser, collection: string, body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<ImportState> {
    this.require(user, collection, 'write')
    const intercepts = this.context.interceptors.has('document:beforeInsert')
    const checks = this.checksFieldNames(collection)
    const beforeBatch = intercepts || checks
      ? async (documents: Document[], lines: number[]) => {
        if (checks) {
          // 3.2.0: the line of the import names the document
          refuseFieldNames(documents.flatMap((document, index) => fieldNameIssues(document, `[line ${lines[index]}]`)))
        }
        return intercepts ? (await this.interceptInsert(user, collection, documents, 'import', lines)).documents : documents
      }
      : undefined
    const state = await importStream(this.collection(collection), body, maxBytes, beforeBatch)
    // published after the import is complete, an aborted import has no event
    if (state.storedIds.length > 0) {
      const insertedIds = state.storedIdTexts
      this.publish('document:create', { ...actingUser(user), collectionName: collection, insertResponse: { wasAcknowledged: true, insertedIds, insertedCount: insertedIds.length, errors: [] } })
    }
    return state
  }

  /** Replaces the document of the path id (decoded body); 404 when it is missing or not in the scope, 409 of a version check. */
  async replace(user: AuthorizedUser, collection: string, id: string, body: Document, internal: InternalWrite = {}): Promise<Schemas['UpdateResponse']> {
    this.require(user, collection, 'write')
    if (internal.restoredFrom === undefined && internal.draft === undefined) {
      this.checkFieldNames(collection, [body], false)
    }
    // the hooks change the body in place: its id is taken before
    const bodyId = body._id
    const { filter, document, onNoMatch } = await this.intercept('document:beforeReplace', user, collection, { filter: await this.scope(user, collection, pathIdFilter(id), 'write'), document: body, ...(internal.draft !== undefined ? { draft: internal.draft } : {}) })
    // the id of the path decides which document is replaced, an interceptor must not change the id of the stored document
    if (!sameId(bodyId, document._id)) {
      throw MongocampError.badRequest('an interceptor must not change the _id of a replaced document')
    }
    const old = await this.oldValues('document:update', collection, filter)
    const result = await this.collection(collection).replaceOne(filter, document)
    if (result.matchedCount === 0) {
      await onNoMatch?.()
    }
    requireMatched(result.matchedCount)
    return this.updated(user, collection, updateResponse(result, id), old.slice(0, 1), 'replace', internal)
  }

  /** Changes the document of the path id with an operator update (`$set`, ...). */
  async update(user: AuthorizedUser, collection: string, id: string, operators: Document): Promise<Schemas['UpdateResponse']> {
    this.require(user, collection, 'write')
    this.checkOperators(operators)
    if (this.checksFieldNames(collection)) {
      refuseFieldNames(updateFieldNameIssues(operators))
    }
    const { filter, update, onNoMatch } = await this.intercept('document:beforeUpdate', user, collection, { filter: await this.scope(user, collection, pathIdFilter(id), 'write'), update: operators, many: false })
    const old = await this.oldValues('document:update', collection, filter)
    const result = await this.collection(collection).updateOne(filter, update)
    if (result.matchedCount === 0) {
      await onNoMatch?.()
    }
    requireMatched(result.matchedCount)
    return this.updated(user, collection, updateResponse(result, id), old.slice(0, 1), 'update')
  }

  /** Changes the documents of a filter (checked by the caller: not empty unless intended). */
  async updateMany(user: AuthorizedUser, collection: string, filter: Document, operators: Document): Promise<Schemas['UpdateResponse']> {
    this.require(user, collection, 'write')
    this.checkOperators(filter, operators)
    if (this.checksFieldNames(collection)) {
      refuseFieldNames(updateFieldNameIssues(operators))
    }
    // 3.0.0 (security review H1): a filter on a hidden field would probe its values by matchedCount
    await this.hidden(user, collection, filter)
    const payload = await this.intercept('document:beforeUpdate', user, collection, { filter: await this.scope(user, collection, filter, 'write'), update: operators, many: true })
    const old = await this.oldValues('document:update', collection, payload.filter)
    const result = await this.collection(collection).updateMany(payload.filter, payload.update)
    return this.updated(user, collection, updateResponse(result), old, 'updateMany')
  }

  /** Deletes the document of the path id (or marks it, soft delete); 404 when it is missing or not in the scope. */
  async remove(user: AuthorizedUser, collection: string, id: string): Promise<Schemas['DeleteResponse']> {
    this.require(user, collection, 'write')
    const { filter, instead } = await this.intercept('document:beforeDelete', user, collection, { filter: await this.scope(user, collection, pathIdFilter(id), 'write'), many: false })
    const old = await this.oldValues('document:delete', collection, filter)
    const result = await this.deleteOrInstead(collection, filter, false, instead)
    requireMatched(result.count)
    return this.deleted(user, collection, { wasAcknowledged: result.acknowledged, deletedCount: result.count }, old.slice(0, result.count), instead !== undefined)
  }

  /** Deletes the documents of a filter (checked by the caller). */
  async removeMany(user: AuthorizedUser, collection: string, filter: Document): Promise<Schemas['DeleteResponse']> {
    this.require(user, collection, 'write')
    this.checkOperators(filter)
    await this.hidden(user, collection, filter)
    const { filter: scoped, instead } = await this.intercept('document:beforeDelete', user, collection, { filter: await this.scope(user, collection, filter, 'write'), many: true })
    const old = await this.oldValues('document:delete', collection, scoped)
    const result = await this.deleteOrInstead(collection, scoped, true, instead)
    return this.deleted(user, collection, { wasAcknowledged: result.acknowledged, deletedCount: result.count }, old, instead !== undefined)
  }

  /** Brings a soft-deleted document back (collections declared with softDelete). */
  async restore(user: AuthorizedUser, collection: string, id: string): Promise<Schemas['UpdateResponse']> {
    this.require(user, collection, 'write')
    const declared = this.context.collections.resolve(this.context, collection)
    if (declared?.behaviours.softDelete === undefined) {
      throw MongocampError.notFound(`the collection ${collection} has no soft delete (declare it with softDelete: true)`)
    }
    const filter = await this.scope(user, collection, pathIdFilter(id), 'restore')
    const old = this.context.events.has('document:restore', collection) ? await this.collection(collection).find(filter).limit(1).toArray() : []
    const result = await this.collection(collection).updateOne(filter, restoreUpdate(declared.behaviours, { now: new Date(), userId: user.acting.userId }))
    if (result.matchedCount === 0) {
      throw MongocampError.notFound('could not find a deleted document with this id')
    }
    const response = updateResponse(result, id)
    this.publish('document:restore', { ...actingUser(user), collectionName: collection, updateResponse: response, oldValues: old })
    return response
  }

  /**
   * Puts a document back to its state after (or before) an audit record (2.11.0): a replace through the hooks (validation, behaviours,
   * access rules; a versioned document gets a new version), or an insert when the document was deleted. Audited as `restore`. 400 for a
   * collection without audit and a record without that state, 404 for a record of another document or a document outside the scope.
   */
  async restoreVersion(user: AuthorizedUser, collection: string, id: string, auditId: string, state: 'after' | 'before' = 'after'): Promise<Schemas['UpdateResponse']> {
    this.require(user, collection, 'write')
    this.require(user, collection, 'read')
    const declared = this.context.collections.resolve(this.context, collection)
    if (declared?.behaviours.audit === undefined) {
      throw MongocampError.badRequest(`the collection ${collection} has no audit (declare it with audit: true)`)
    }
    if (!/^[0-9a-f]{24}$/i.test(auditId)) {
      throw MongocampError.notFound('could not find the audit record')
    }
    const documentId = pathIdFilter(id)._id
    const record = await auditCollectionOf<Document>(this.context).findOne({ _id: new ObjectId(auditId), collection: declared.definition.name, database: declared.databaseName }, { ...readOptions, ...(this.binding !== undefined ? { session: this.binding.session } : {}) })
    if (record === null || idKey(record.documentId) !== idKey(documentId)) {
      throw MongocampError.notFound('could not find the audit record of this document')
    }
    const snapshot = record[state] as Document | undefined
    if (snapshot === undefined || snapshot === null || typeof snapshot !== 'object' || Object.keys(snapshot).length <= 1) {
      throw MongocampError.badRequest(`the audit record has no document ${state} the ${String(record.operation)}`)
    }
    const { _id: _ignored, ...fields } = snapshot
    const current = await this.collection(collection).findOne(await this.scope(user, collection, pathIdFilter(id), 'write'), readOptions)
    if (current !== null) {
      const body: Document = { ...fields }
      const versioned = declared.behaviours.versioned
      if (versioned !== undefined) {
        // the version of the stored document: the restore is a new version on top of it (3.2.1: also in mode timestamp, whose version is
        // the updatedAt of timestamps; the snapshot's older time always answered 409)
        setPath(body, versioned.field, valueAt(current, versioned.field))
      }
      return this.replace(user, collection, id, body, { restoredFrom: record._id })
    }
    if ((await this.collection(collection).countDocuments(pathIdFilter(id), { limit: 1 })) > 0) {
      // stored, but not for this caller
      throw MongocampError.notFound('could not find document')
    }
    // 3.0.0 (security review L1): a deleted document comes back only when its snapshot is in the scope of the caller (the own note, the
    // own tenant), else it answers 404 like a missing one
    const scope = await this.scope(user, collection, {}, 'write')
    if (Object.keys(scope).length > 0) {
      const database = databaseOf(this.context.database, parseCollectionName(collection))
      const matching = await database.aggregate([{ $documents: [{ ...fields, _id: record.documentId }] }, { $match: scope }, { $limit: 1 }]).toArray()
      if (matching.length === 0) {
        throw MongocampError.notFound('could not find document')
      }
    }
    const inserted = await this.insert(user, collection, { _id: record.documentId, ...fields }, { restoredFrom: record._id })
    return { wasAcknowledged: inserted.wasAcknowledged, upsertedIds: inserted.insertedIds ?? [], modifiedCount: 0, matchedCount: 0 }
  }

  /** A stored document with its pending changes (drafts), for the editors. */
  private workingCopy(collection: string, document: Document): Document {
    const declared = this.context.collections.resolve(this.context, collection)
    return declared?.behaviours.drafts !== undefined ? workingCopy(declared, document) : document
  }

  /**
   * Publishes, unpublishes or discards the working copy of a document (2.11.0, collections with `drafts`): a replace through the hooks
   * (validation, behaviours, access rules, audit as `publish` / `unpublish` / `discardDraft`, a live event). Publish makes the working
   * copy the published state; unpublish makes it the document again and hides it from readers; discard drops it. 404 for a document
   * outside the caller's write scope, 400 for a collection without drafts and a discard without changes.
   */
  async changeDraft(user: AuthorizedUser, collection: string, id: string, action: DraftAction): Promise<Schemas['UpdateResponse']> {
    this.require(user, collection, 'write')
    const declared = this.context.collections.resolve(this.context, collection)
    if (declared?.behaviours.drafts === undefined) {
      throw MongocampError.badRequest(`the collection ${collection} has no drafts (declare it with drafts: true)`)
    }
    const stored = await this.collection(collection).findOne(await this.scope(user, collection, pathIdFilter(id), 'write'), readOptions)
    if (stored === null) {
      throw MongocampError.notFound('could not find document')
    }
    if (action === 'discard' && stored[DraftFields.draft] === undefined) {
      throw MongocampError.badRequest('the document has no changes to discard')
    }
    const { _id: _ignored, ...content } = action === 'discard' ? { ...stored } : workingCopy(declared, stored)
    const versioned = declared.behaviours.versioned
    if (versioned !== undefined && versioned.mode === 'counter') {
      setPath(content, versioned.field, getPath(stored, versioned.field))
    }
    return this.replace(user, collection, id, content, { draft: action })
  }

  /** The audit records of a filter (a document or the collection), newest first. */
  async auditRecords(filter: Document, paging: Paging, count: CountMode = 'exact'): Promise<PageResult> {
    return readPage(auditCollectionOf<Document>(this.context), { filter, sort: { at: -1, _id: -1 }, projection: {} }, this.limited(paging), count)
  }
}
