import type { Ref } from 'vue'
import type { DeleteResponse, InsertResponse, UpdateResponse } from '../api'
import type { ExpandedDocument, ExpandHead, ExpandPath } from '@sfxcode/mongocamp-server-core'
import type { MongocampRequestError } from '../utils/requestError'

/**
 * The types of the typed collection composables (3.0.0: moved out of `composables/mongocampCollection.ts`, which imports `#app`, so the
 * module entry and the `node` tsconfig of an application can use them).
 */

/** An error of a request (3.0.0: a class, `utils/requestError.ts`; a `ResponseError` of the generated client with the answer's fields). */
export type { MongocampRequestError } from '../utils/requestError'

export interface CollectionFindOptions {
  /** A Lucene filter (`status:open AND qty:[1 TO 5]`). */
  filter?: string
  /** Fields to sort by, `-name` for descending. */
  sort?: string[]
  /** Fields to read. */
  projection?: string[]
  page?: number
  rowsPerPage?: number
  /** Wildcards of the filter ignore the case. */
  filterCaseInsensitive?: boolean
  /** Soft-deleted documents too (collections declared with `softDelete`, administrators of the collection only). */
  withDeleted?: boolean
  /**
   * References to expand (2.4.0): declared `refs` fields become the referenced documents, read with your grants on their collection
   * (`null`, or left out of an array, when you cannot read one).
   */
  expand?: readonly string[]
  /** Full-text search (2.10.0, collections declared with `search`): the best matches first unless `sort` is given. */
  q?: string
  /** The working copies (2.11.0, collections declared with `drafts`), also of documents that were never published; for editors. */
  drafts?: boolean
}

/** The options of a find that expands the references `K`. */
export type ExpandingFindOptions<K extends string> = Omit<CollectionFindOptions, 'expand'> & { expand: readonly K[] }

/** The options of a find: `expand` only with the references of the collection. */
export type FindOptionsOf<Refs> = Omit<CollectionFindOptions, 'expand'> & { expand?: readonly ExpandPath<Refs>[] }

/** A document of `T` with the references `K` of `Refs` expanded to the documents of the declared collections. */
export type Expanded<T, Refs, K extends ExpandPath<Refs>> = ExpandedDocument<T, Refs, ExpandHead<K, Refs>, MongocampCollections>

/** Marks a document that was read with `expand`: its expanded fields (an enumerable symbol, kept by spreads, never sent). */
export const ExpandedFields: unique symbol = Symbol.for('mongocamp.expanded') as never

/** Marks the documents of a read with `expand` (`ExpandedFields`), for writing them back. */
export function markExpanded<D extends Record<string, unknown>>(document: D, fields: readonly string[] | undefined): D {
  if (fields !== undefined && fields.length > 0) {
    Object.defineProperty(document, ExpandedFields, { value: [...fields], enumerable: true, configurable: true, writable: true })
  }
  return document
}

export interface UpdateOptions {
  /** On a version conflict, apply the changes once more to the stored document (its version) instead of failing. */
  retryOnConflict?: boolean
}

export interface CollectionPage<T> {
  documents: T[]
  page: number
  rowsPerPage: number
  /** The number of matching documents and pages, from the pagination headers (absent when the server does not count). */
  countRows?: number
  countPages?: number
}

/** One change of a document from the audit records (collections declared with `audit`, 2.3.0); before and after decoded and typed. */
export interface AuditEntry<T> {
  /** 3.1.2: the id of the record (hex string), the `auditId` of `restoreVersion`. */
  id: string
  operation: 'insert' | 'replace' | 'update' | 'delete' | 'softDelete' | 'restore' | 'publish' | 'unpublish' | 'discardDraft'
  user: string
  /** 3.1.1: the administrator who wrote for `user` (`X-AUTH-ACT-AS`). */
  actedBy?: string
  at: Date
  documentId?: unknown
  before?: T
  after?: T
  /** A write of many documents: the number of documents and how many of them have a record. */
  summary?: { count: number, recorded: number }
  /** The record the document was put back from (`restoreVersion`). */
  restoredFrom?: unknown
}

/** The id of a document: the text of the path, an `ObjectId` or a document with `_id`. */
/** (2.5.0: `_id` optional, as in the type of a declared schema; a document without one is refused when it is used.) */
export type DocumentIdentity = string | number | { toHexString: () => string } | { _id?: unknown }

/** A view of a declared collection (2.10.0): its parameters and the type of its results. */
export interface ViewSignature {
  params: unknown
  result: unknown
}

export interface TypedCollection<T, I = T, Refs = Record<string, string>, Views = Record<string, ViewSignature>> {
  readonly name: string
  find: {
    <K extends ExpandPath<Refs>>(options: ExpandingFindOptions<K>): Promise<Expanded<T, Refs, K>[]>
    (options?: FindOptionsOf<Refs>): Promise<T[]>
  }
  findPage: {
    <K extends ExpandPath<Refs>>(options: ExpandingFindOptions<K>): Promise<CollectionPage<Expanded<T, Refs, K>>>
    (options?: FindOptionsOf<Refs>): Promise<CollectionPage<T>>
  }
  /** The document, `null` when there is none with the id. */
  findById: {
    <K extends ExpandPath<Refs>>(id: DocumentIdentity, options: { expand: readonly K[], drafts?: boolean }): Promise<Expanded<T, Refs, K> | null>
    (id: DocumentIdentity, options?: { expand?: readonly ExpandPath<Refs>[], drafts?: boolean }): Promise<T | null>
  }
  /** Inserts a document; fields the server writes (timestamps, owner, version) and protected fields are left out. */
  insert: (document: I) => Promise<InsertResponse>
  insertMany: (documents: I[]) => Promise<InsertResponse>
  /**
   * Replaces the whole document. Given the document that was read (not only its id), its version goes with the request: a change of
   * someone else in the meantime answers 409 (`isConflict`) instead of being overwritten. Expanded references are sent as their ids; a
   * document read with `expand` whose reference is `null` or an array is refused (a reference you cannot read is unknown here) — use
   * `update` with the changed fields.
   */
  replace: (target: DocumentIdentity, document: I, options?: UpdateOptions) => Promise<UpdateResponse>
  /** Changes the given fields (`$set`); with the document that was read, its version goes with the request (see `replace`). */
  update: (target: DocumentIdentity, changes: Partial<T>, options?: UpdateOptions) => Promise<UpdateResponse>
  remove: (id: DocumentIdentity) => Promise<DeleteResponse>
  /** Brings a soft-deleted document back (collections declared with `softDelete`). */
  restore: (id: DocumentIdentity) => Promise<UpdateResponse>
  /** Puts the document back to its state after (or before) an audit record of `history` (2.11.0, collections declared with `audit`). */
  restoreVersion: (id: DocumentIdentity, auditId: string, options?: { state?: 'after' | 'before' }) => Promise<UpdateResponse>
  /** Makes the working copy the published state (2.11.0, collections declared with `drafts`). */
  publish: (id: DocumentIdentity) => Promise<UpdateResponse>
  /** Makes the document a draft again, hidden from readers (2.11.0). */
  unpublish: (id: DocumentIdentity) => Promise<UpdateResponse>
  /** Drops the pending changes of a published document (2.11.0). */
  discardDraft: (id: DocumentIdentity) => Promise<UpdateResponse>
  /**
   * Whether the session user owns the document (collections declared with `owner`), for edit buttons. Reactive: false until the declaration
   * is loaded (once per collection), then the answer.
   */
  isMine: (document: T | null | undefined) => boolean
  /** The pages of a find as reactive state. */
  paginated: {
    <K extends ExpandPath<Refs>>(options: Omit<ExpandingFindOptions<K>, 'page'>): PaginatedCollection<Expanded<T, Refs, K>>
    (options?: Omit<FindOptionsOf<Refs>, 'page'>): PaginatedCollection<T>
  }
  /** The changes of a document, newest first (collections declared with `audit`). */
  history: (id: DocumentIdentity, options?: { page?: number, rowsPerPage?: number }) => Promise<AuditEntry<T>[]>
  /**
   * Runs a declared view of the collection (2.10.0, `views` of the declaration): its parameters are checked by the server, the results
   * come decoded (`ObjectId`, `Date`) and typed by the `result` schema of the view.
   */
  view: <V extends keyof Views & string>(name: V, params?: Views[V] extends ViewSignature ? Views[V]['params'] : unknown, options?: { page?: number, rowsPerPage?: number }) => Promise<Array<Views[V] extends ViewSignature ? Views[V]['result'] : Record<string, unknown>>>
}

export interface PaginatedCollection<T> {
  documents: Ref<T[]>
  page: Ref<number>
  rowsPerPage: Ref<number>
  countRows: Ref<number | undefined>
  countPages: Ref<number | undefined>
  pending: Ref<boolean>
  error: Ref<MongocampRequestError | null>
  load: () => Promise<void>
  goToPage: (page: number) => Promise<void>
  nextPage: () => Promise<void>
  previousPage: () => Promise<void>
}
