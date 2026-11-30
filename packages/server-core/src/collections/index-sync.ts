import type { Collection, Db, Document, IndexDescriptionInfo } from 'mongodb'
import { BSON } from 'mongodb'
import type { MongocampLogger } from '../logger'
import type { DeclaredCollection } from './declarations'
import type { ResolvedIndex } from './indexes'
import { OwnIndexPrefix } from './indexes'

/**
 * The indexes of a declared collection at the start (2.4.0). The sync only manages its **own** indexes (names `mongocamp_idx_*`):
 *
 * - a missing one is created (all missing ones in one `createIndexes`);
 * - one whose key or options changed is dropped and created again — MongoDB cannot change most index options; only the seconds of a TTL
 *   index are changed in place (`collMod`);
 * - an own index that is no longer declared is dropped;
 * - an index of someone else (made by hand, by another tool, `_id_`) is never touched, only reported;
 * - a failure (e.g. duplicate values for a unique index) is logged; the start goes on, the other indexes are synced.
 *
 * Every instance runs it; the second one changes nothing.
 */

export interface IndexSyncResult {
  collection: string
  created: string[]
  replaced: string[]
  dropped: string[]
  unchanged: string[]
  /** Indexes that are not own ones (left alone). */
  foreign: string[]
  /** Indexes that could not be created or changed, with the reason. */
  failed: Array<{ name: string, reason: string }>
}

/** The options of a stored index that a declaration can set, as the sync compares them. */
function storedOptions(index: IndexDescriptionInfo): Document {
  const options: Document = {}
  for (const option of ['unique', 'sparse', 'expireAfterSeconds', 'partialFilterExpression', 'collation'] as const) {
    if (index[option] !== undefined) {
      options[option] = index[option]
    }
  }
  if (options.collation !== undefined && typeof options.collation === 'object') {
    // MongoDB answers the collation with all its defaults; only the locale (and what the declaration set) count
    options.collation = { locale: (options.collation as Document).locale }
  }
  return options
}

/** The key of a text index as declared (MongoDB stores `{ _fts: 'text', _ftsx: 1 }` and the fields in `weights`). */
function storedKey(index: IndexDescriptionInfo): Document {
  if ('_fts' in index.key) {
    return Object.fromEntries(Object.keys((index as { weights?: Document }).weights ?? {}).map(field => [field, 'text']))
  }
  return index.key
}

function canonical(value: unknown): string {
  return BSON.EJSON.stringify({ v: value }, { relaxed: true })
}

/** Whether a stored index is the declared one (same key in the same order, same options; numbers compared by value). */
function sameIndex(stored: IndexDescriptionInfo, declared: ResolvedIndex): boolean {
  const declaredOptions = { ...declared.options }
  if (declaredOptions.collation !== undefined) {
    declaredOptions.collation = { locale: (declaredOptions.collation as Document).locale }
  }
  return canonical(storedKey(stored)) === canonical(declared.key) && canonical(storedOptions(stored)) === canonical(declaredOptions)
}

/** Whether only the seconds of a TTL index differ (changed in place). */
function onlyTtlDiffers(stored: IndexDescriptionInfo, declared: ResolvedIndex): boolean {
  if (stored.expireAfterSeconds === undefined || declared.options.expireAfterSeconds === undefined) {
    return false
  }
  return sameIndex({ ...stored, expireAfterSeconds: declared.options.expireAfterSeconds } as IndexDescriptionInfo, declared)
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Syncs the indexes of one declared collection; never throws (an unexpected failure is reported in `failed`). */
export async function syncIndexes(db: Db, declared: DeclaredCollection, logger: MongocampLogger): Promise<IndexSyncResult> {
  const target = `${db.databaseName}:${declared.definition.name}`
  const result: IndexSyncResult = { collection: target, created: [], replaced: [], dropped: [], unchanged: [], foreign: [], failed: [] }
  try {
    await sync(db, declared, logger, result)
  }
  catch (error) {
    result.failed.push({ name: '*', reason: reason(error) })
    logger.warn(`[mongocamp] indexes of ${target} could not be synced: ${reason(error)}`)
  }
  return result
}

async function sync(db: Db, declared: DeclaredCollection, logger: MongocampLogger, result: IndexSyncResult): Promise<void> {
  const name = declared.definition.name
  const target = result.collection
  const collection: Collection = db.collection(name)
  // a collection that does not exist yet has no indexes
  const stored: IndexDescriptionInfo[] = await collection.indexes().catch((error: { code?: number }) => {
    if (error.code === 26) {
      return []
    }
    throw error
  })
  const declaredByName = new Map(declared.indexes.map(index => [index.name, index]))
  const toCreate: ResolvedIndex[] = []

  for (const index of stored) {
    const own = index.name?.startsWith(OwnIndexPrefix) === true
    const wanted = index.name !== undefined ? declaredByName.get(index.name) : undefined
    if (!own) {
      if (index.name !== '_id_') {
        result.foreign.push(index.name ?? '?')
      }
      continue
    }
    try {
      if (wanted === undefined) {
        await collection.dropIndex(index.name!)
        result.dropped.push(index.name!)
      }
      else if (sameIndex(index, wanted)) {
        result.unchanged.push(wanted.name)
      }
      else if (onlyTtlDiffers(index, wanted)) {
        await db.command({ collMod: name, index: { name: wanted.name, expireAfterSeconds: wanted.options.expireAfterSeconds } })
        result.replaced.push(wanted.name)
      }
      else {
        await collection.dropIndex(wanted.name)
        toCreate.push(wanted)
        result.replaced.push(wanted.name)
      }
    }
    catch (error) {
      result.failed.push({ name: index.name!, reason: reason(error) })
    }
  }
  const storedNames = new Set(stored.map(index => index.name))
  toCreate.push(...declared.indexes.filter(index => !storedNames.has(index.name)))

  for (const index of toCreate) {
    // one by one: a failing index (duplicates for a unique one) must not keep the others from being built
    try {
      await collection.createIndex(index.key as Document, { ...index.options, name: index.name })
      if (!result.replaced.includes(index.name)) {
        result.created.push(index.name)
      }
    }
    catch (error) {
      result.replaced = result.replaced.filter(entry => entry !== index.name)
      result.failed.push({ name: index.name, reason: reason(error) })
    }
  }

  for (const [kind, names] of [['created', result.created], ['replaced', result.replaced], ['dropped', result.dropped]] as const) {
    if (names.length > 0) {
      logger.info(`[mongocamp] indexes of ${target} ${kind}: ${names.join(', ')}`)
    }
  }
  if (result.foreign.length > 0 && declared.indexes.length > 0) {
    logger.info(`[mongocamp] indexes of ${target} not declared, left alone: ${result.foreign.join(', ')}`)
  }
  for (const failure of result.failed) {
    logger.warn(`[mongocamp] index ${failure.name} of ${target} could not be set, the server starts without it: ${failure.reason}`)
  }
}
