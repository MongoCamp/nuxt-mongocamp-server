import type { Db, Document } from 'mongodb'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import type { MongocampLogger } from '../logger'
import type { ResolvedBehaviours } from './behaviours'
import type { DeclaredCollection, MongocampCollectionDefinition } from './declarations'
import { stampUpdate } from './timestamps'
import { withIncrement } from './versioned'

/**
 * The behaviour `softDelete` (2.3.0): a delete sets the deleted mark (`deletedAt`) instead of removing the document, every read hides
 * marked documents (`document:beforeRead`), an administrator sees them with `withDeleted=true`, `POST …/documents/{id}/restore` removes
 * the mark, and `purgeAfterDays` removes marked documents for good (a TTL index).
 */

type SoftDelete = NonNullable<ResolvedBehaviours['softDelete']>

/** The condition of the documents that are not deleted. */
export function notDeleted(softDelete: SoftDelete): Document {
  return { [softDelete.field]: { $exists: false } }
}

/** The update that restores a document: the mark removed, the change fields of `timestamps` set. */
export function restoreUpdate(behaviours: ResolvedBehaviours, stamp: { now: Date, userId: string }): Document {
  const update: Document = { $unset: { [behaviours.softDelete!.field]: '' } }
  const stamped = behaviours.timestamps !== undefined ? stampUpdate(update, behaviours.timestamps, stamp) : update
  return behaviours.versioned !== undefined ? withIncrement(stamped, behaviours.versioned) : stamped
}

/** Registers the behaviour for the given declarations; `clock` for tests. The returned function removes it. */
export function registerSoftDelete(context: MongocampContext, own: Set<MongocampCollectionDefinition>, clock: () => Date = () => new Date()): () => void {
  const declaredFor = (collection: string): { declared: DeclaredCollection, softDelete: SoftDelete } | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) && declared.behaviours.softDelete !== undefined
      ? { declared, softDelete: declared.behaviours.softDelete }
      : undefined
  }
  const removers = [
    // after the hooks of the application: the behaviour decides what a delete does
    context.interceptors.on('document:beforeDelete', (event: WriteInterceptorPayloads['document:beforeDelete']) => {
      const found = declaredFor(event.collectionName)
      if (found !== undefined) {
        const set: Document = { [found.softDelete.field]: clock() }
        const timestamps = found.declared.behaviours.timestamps
        const stamped = timestamps !== undefined ? stampUpdate({ $set: set }, timestamps, { now: set[found.softDelete.field] as Date, userId: event.user.userId }) : { $set: set }
        const versioned = found.declared.behaviours.versioned
        event.instead = { update: versioned !== undefined ? withIncrement(stamped, versioned) : stamped }
      }
    }, { stage: 'system' }),

    context.interceptors.on('document:beforeRead', (event: WriteInterceptorPayloads['document:beforeRead']) => {
      const found = declaredFor(event.collectionName)
      if (found === undefined) {
        return
      }
      if (event.operation === 'restore') {
        // only marked documents can be restored
        event.scopes.push({ [found.softDelete.field]: { $exists: true } })
      }
      else if (event.operation === 'write' || !event.withDeleted) {
        event.scopes.push(notDeleted(found.softDelete))
      }
    }, { stage: 'system' }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}

/** The name of the TTL index of `purgeAfterDays`. */
export function purgeIndexName(softDelete: SoftDelete): string {
  return `mongocamp_purge_${softDelete.field}`
}

/**
 * The TTL index of `purgeAfterDays`: created, changed (`collMod`) when the days differ, dropped when the option is gone. Never throws, a
 * failure is logged.
 */
export async function syncPurgeIndex(db: Db, declared: DeclaredCollection, logger: MongocampLogger): Promise<'created' | 'changed' | 'dropped' | 'unchanged' | 'failed'> {
  const softDelete = declared.behaviours.softDelete
  if (softDelete === undefined) {
    return 'unchanged'
  }
  const name = purgeIndexName(softDelete)
  const collection = db.collection(declared.definition.name)
  try {
    const existing = (await collection.indexes().catch(() => [])).find(index => index.name === name)
    if (softDelete.purgeAfterDays === undefined) {
      if (existing === undefined) {
        return 'unchanged'
      }
      await collection.dropIndex(name)
      logger.info(`[mongocamp] purge index of ${db.databaseName}:${declared.definition.name} dropped`)
      return 'dropped'
    }
    const seconds = Math.round(softDelete.purgeAfterDays * 86_400)
    if (existing === undefined) {
      await collection.createIndex({ [softDelete.field]: 1 }, { name, expireAfterSeconds: seconds, partialFilterExpression: { [softDelete.field]: { $exists: true } } })
      logger.info(`[mongocamp] purge index of ${db.databaseName}:${declared.definition.name} created (${softDelete.purgeAfterDays} days)`)
      return 'created'
    }
    if (existing.expireAfterSeconds === seconds) {
      return 'unchanged'
    }
    await db.command({ collMod: declared.definition.name, index: { name, expireAfterSeconds: seconds } })
    logger.info(`[mongocamp] purge index of ${db.databaseName}:${declared.definition.name} changed (${softDelete.purgeAfterDays} days)`)
    return 'changed'
  }
  catch (error) {
    logger.warn(`[mongocamp] purge index of ${db.databaseName}:${declared.definition.name} could not be set: ${error instanceof Error ? error.message : String(error)}`)
    return 'failed'
  }
}
