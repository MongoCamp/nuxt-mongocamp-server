import { randomUUID } from 'node:crypto'
import type { Collection, Document } from 'mongodb'
import { convertFields } from '../bson/request'
import type { MongocampDatabase } from '../database'
import { OwnIndexPrefix } from './indexes'
import type { CollectionName } from './names'
import { collectionNames, databaseOf, fullName } from './names'

/**
 * Copies a collection in its database (`CollectionCopyService.scala`). The copy is made in a temporary collection and renamed to the
 * target at the end: the target (when it is replaced) is only touched when the copy is complete, a failure leaves it as it was and the
 * temporary collection is dropped.
 */

export interface CopyResult {
  count: number
  /** The indexes created on the target. */
  indexes: number
  /** 2.8.0: the own indexes (`mongocamp_idx_*`) of a declaration that were not copied to an undeclared target. */
  skippedIndexes: number
}

/**
 * Recreates the indexes of `source` (without `_id_`) on `target` from their full specification. The own indexes of a declaration
 * (`mongocamp_idx_*`, 2.8.0) only go to a declared target: on any other collection no index sync would ever manage them.
 */
async function copyIndexes(source: Collection, target: Collection, withOwnIndexes: boolean): Promise<{ indexes: number, skippedIndexes: number }> {
  const all = (await source.listIndexes().toArray()).filter(index => index.name !== '_id_')
  const indexes = withOwnIndexes ? all : all.filter(index => !String(index.name).startsWith(OwnIndexPrefix))
  if (indexes.length > 0) {
    const specifications = indexes.map((index) => {
      const { v: _version, ns: _namespace, ...specification } = index as Document
      return specification
    })
    await target.db.command({ createIndexes: target.collectionName, indexes: specifications })
  }
  return { indexes: indexes.length, skippedIndexes: all.length - indexes.length }
}

export async function copyCollection(
  database: MongocampDatabase,
  source: CollectionName,
  target: CollectionName,
  filter: Record<string, unknown>,
  withIndexes: boolean,
  replaceTarget: boolean,
  temporaryPrefix: string,
  targetDeclared = false,
): Promise<CopyResult> {
  const db = databaseOf(database, source)
  const temporaryName = `${temporaryPrefix}copy_${randomUUID().replaceAll('-', '')}`
  try {
    // $out is run by the server itself: the aggregate route refuses it for the clients
    const pipeline: Document[] = Object.keys(filter).length === 0 ? [] : [{ $match: convertFields(filter) }]
    pipeline.push({ $out: temporaryName })
    await db.collection(source.name).aggregate(pipeline, { allowDiskUse: true }).toArray()
    // $out creates no collection for an empty result in every version
    if (!(await collectionNames(db)).includes(temporaryName)) {
      await db.createCollection(temporaryName)
    }
    const copied = withIndexes ? await copyIndexes(db.collection(source.name), db.collection(temporaryName), targetDeclared) : { indexes: 0, skippedIndexes: 0 }
    await db.collection(temporaryName).rename(target.name, { dropTarget: replaceTarget })
    return { count: await db.collection(target.name).countDocuments(), ...copied }
  }
  finally {
    if ((await collectionNames(db)).includes(temporaryName)) {
      await db.collection(temporaryName).drop()
    }
  }
}

export function copyResponse(target: CollectionName, result: CopyResult) {
  return { name: fullName(target), count: result.count, indexes: result.indexes, skippedIndexes: result.skippedIndexes }
}
