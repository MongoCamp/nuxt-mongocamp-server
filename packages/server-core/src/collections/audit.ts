import type { Collection, Document } from 'mongodb'
import type { MongocampContext } from '../context'
import type { DeclaredCollection, MongocampCollectionDefinition } from './declarations'
import { collectionOf } from './names'

/**
 * The behaviour `audit` (2.3.0): every write to the collection leaves a record with the operation, the user, the time and the document
 * before and after, in `<AUTH_PREFIX>audit` of the default database, kept for `retentionDays` (a TTL index on `expiresAt`).
 *
 * Built on the events, so it is best effort like them: written after the request is answered, a failure is logged and does not fail the
 * write. A write of many documents records up to `MaxOldValues` documents and one summary record with the count. An import records the
 * ids of the documents only.
 */

/** `restore`: a soft-deleted document came back, or (with `restoredFrom`, 2.11.0) a document was put back from an audit record. */
export type AuditOperation = 'insert' | 'replace' | 'update' | 'delete' | 'softDelete' | 'restore' | 'publish' | 'unpublish' | 'discardDraft'

export interface AuditRecord {
  collection: string
  database: string
  /** The `_id` of the document; absent on a summary record. */
  documentId?: unknown
  operation: AuditOperation
  user: string
  /** 3.1.1: the administrator who wrote for `user` (header `X-AUTH-ACT-AS`). */
  actedBy?: string
  at: Date
  before?: Document
  after?: Document
  /** A summary of a write of many documents: the number of documents and how many of them have a record. */
  summary?: { count: number, recorded: number }
  /** The audit record the document was put back from (2.11.0, `restoreVersion`). */
  restoredFrom?: unknown
  /** When MongoDB deletes the record (TTL). */
  expiresAt: Date
}

export const AuditCollection = 'audit'

/** The audit records of the server: `<AUTH_PREFIX>audit` in the default database. */
export function auditCollectionOf<T extends Document = AuditRecord>(context: Pick<MongocampContext, 'database'>): Collection<T> {
  return context.database.db().collection<T>(context.database.internalCollectionName(AuditCollection))
}

/** The records of one write. */
export function auditRecords(input: {
  declared: DeclaredCollection
  operation: AuditOperation
  user: string
  actedBy?: string | undefined
  at: Date
  documents: Array<{ before?: Document | undefined, after?: Document | undefined }>
  count?: number
  restoredFrom?: unknown
}): AuditRecord[] {
  const { declared, operation, user, at } = input
  const expiresAt = new Date(at.getTime() + declared.behaviours.audit!.retentionDays * 86_400_000)
  const base = { collection: declared.definition.name, database: declared.databaseName, operation, user, ...(input.actedBy !== undefined ? { actedBy: input.actedBy } : {}), at, expiresAt, ...(input.restoredFrom !== undefined ? { restoredFrom: input.restoredFrom } : {}) }
  const records: AuditRecord[] = input.documents.map(({ before, after }) => ({
    ...base,
    documentId: (after ?? before)?._id,
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {}),
  }))
  if (input.count !== undefined && input.count > input.documents.length) {
    records.push({ ...base, summary: { count: input.count, recorded: input.documents.length } })
  }
  return records
}

/** Creates the indexes of the audit records (history per document, TTL); idempotent. */
export async function ensureAuditIndexes(context: Pick<MongocampContext, 'database' | 'logger'>): Promise<void> {
  try {
    await auditCollectionOf(context).createIndexes([
      { key: { collection: 1, database: 1, documentId: 1, at: -1 }, name: 'mongocamp_audit_history' },
      { key: { expiresAt: 1 }, name: 'mongocamp_audit_retention', expireAfterSeconds: 0 },
    ])
  }
  catch (error) {
    context.logger.warn(`[mongocamp] the indexes of the audit records could not be created: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Registers the behaviour for the given declarations; `clock` for tests. The returned function removes it. */
export function registerAudit(context: MongocampContext, own: Set<MongocampCollectionDefinition>, clock: () => Date = () => new Date()): () => void {
  const declaredFor = (collection: string): DeclaredCollection | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) && declared.behaviours.audit !== undefined ? declared : undefined
  }
  const accepts = (collection: string): boolean => declaredFor(collection) !== undefined
  const write = async (records: AuditRecord[]): Promise<void> => {
    if (records.length > 0) {
      await auditCollectionOf(context).insertMany(records, { ordered: false })
    }
  }
  /** The documents after a write, by the ids of the documents before it. */
  const afterOf = async (collection: string, before: Document[]): Promise<Map<string, Document>> => {
    if (before.length === 0) {
      return new Map()
    }
    const after = await collectionOf(context.database, collection).find({ _id: { $in: before.map(document => document._id) } }).toArray()
    return new Map(after.map(document => [idText(document._id), document]))
  }
  const logged = (action: () => Promise<void>) => action().catch(error => context.logger.error('[mongocamp] audit records could not be written', error))

  const removers = [
    context.events.on('document:create', event => logged(async () => {
      const declared = declaredFor(event.collectionName)!
      const ids = new Set(event.insertResponse.insertedIds ?? [])
      const documents = event.documents !== undefined
        ? event.documents.filter(document => ids.has(idText(document._id))).map(after => ({ after }))
        // an import: only the ids
        : [...ids].map(id => ({ after: { _id: id } }))
      const restoredFrom = event.restoredFrom
      await write(auditRecords({ declared, operation: restoredFrom !== undefined ? 'restore' : 'insert', user: event.user.userId, actedBy: event.actedBy?.userId, at: clock(), documents, restoredFrom }))
    }), { collections: accepts }),

    context.events.on('document:update', event => logged(async () => {
      const declared = declaredFor(event.collectionName)!
      const after = await afterOf(event.collectionName, event.oldValues)
      const documents = event.oldValues.map(before => ({ before, after: after.get(idText(before._id)) }))
      const operation: AuditOperation = event.restoredFrom !== undefined
        ? 'restore'
        : event.draft === 'discard' ? 'discardDraft' : event.draft ?? (event.source === 'replace' ? 'replace' : 'update')
      await write(auditRecords({ declared, operation, user: event.user.userId, actedBy: event.actedBy?.userId, at: clock(), documents, count: event.updateResponse.modifiedCount, restoredFrom: event.restoredFrom }))
    }), { collections: accepts }),

    context.events.on('document:delete', event => logged(async () => {
      const declared = declaredFor(event.collectionName)!
      const soft = event.softDeleted === true
      const after = soft ? await afterOf(event.collectionName, event.oldValues) : new Map<string, Document>()
      const documents = event.oldValues.map(before => ({ before, ...(soft ? { after: after.get(idText(before._id)) } : {}) }))
      await write(auditRecords({ declared, operation: soft ? 'softDelete' : 'delete', user: event.user.userId, actedBy: event.actedBy?.userId, at: clock(), documents, count: event.deleteResponse.deletedCount }))
    }), { collections: accepts }),

    context.events.on('document:restore', event => logged(async () => {
      const declared = declaredFor(event.collectionName)!
      const after = await afterOf(event.collectionName, event.oldValues)
      await write(auditRecords({ declared, operation: 'restore', user: event.user.userId, actedBy: event.actedBy?.userId, at: clock(), documents: event.oldValues.map(before => ({ before, after: after.get(idText(before._id)) })) }))
    }), { collections: accepts }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}

/** The id of an insert response is text (hex of an ObjectId or the value); the documents hold the stored value. */
function idText(id: unknown): string {
  return typeof (id as { toHexString?: unknown })?.toHexString === 'function' ? (id as { toHexString: () => string }).toHexString() : String(id)
}
