import type { Document } from 'mongodb'
import { isPlainObject } from '../bson/request'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import type { ResolvedBehaviours } from './behaviours'
import { preservesOnInsert, preservesOnUpdate } from './behaviours'
import type { MongocampCollectionDefinition } from './declarations'
import { getPath, setPath } from './protect'

/**
 * The behaviour `timestamps` (2.3.0): the server writes the creation and change time and, when configured, the user of the request
 * (`createdBy`, `updatedBy`) on every write path. Runs in the stage `system`, after the validation, and after the guard put the stored
 * values of a replace back — so the creation values survive every later write. Clients cannot send these fields (guard).
 */

type Timestamps = NonNullable<ResolvedBehaviours['timestamps']>

/** The values of a write: one time for all documents of a request (or a batch of an import) and the user of the request. */
export interface WriteStamp {
  now: Date
  userId: string
}

/** Sets the creation and change fields of a new document; with `keepSent` the fields the document already has stay. */
export function stampInsert(document: Document, timestamps: Timestamps, stamp: WriteStamp, keepSent = false): void {
  const write = (path: string, value: unknown) => {
    if (!keepSent || getPath(document, path) === undefined) {
      setPath(document, path, value)
    }
  }
  write(timestamps.createdAt, stamp.now)
  write(timestamps.updatedAt, stamp.now)
  if (timestamps.createdBy !== undefined) {
    write(timestamps.createdBy, stamp.userId)
  }
  if (timestamps.updatedBy !== undefined) {
    write(timestamps.updatedBy, stamp.userId)
  }
}

/**
 * Sets the change fields of a replacing document; the creation fields stay as stored (put back by the guard), a document without them
 * (stored before the behaviour was switched on) gets the values of this write.
 */
export function stampReplace(document: Document, timestamps: Timestamps, stamp: WriteStamp, keepSent = false): void {
  if (getPath(document, timestamps.createdAt) === undefined) {
    setPath(document, timestamps.createdAt, stamp.now)
  }
  if (timestamps.createdBy !== undefined && getPath(document, timestamps.createdBy) === undefined) {
    setPath(document, timestamps.createdBy, stamp.userId)
  }
  if (!keepSent || getPath(document, timestamps.updatedAt) === undefined) {
    setPath(document, timestamps.updatedAt, stamp.now)
  }
  if (timestamps.updatedBy !== undefined && (!keepSent || getPath(document, timestamps.updatedBy) === undefined)) {
    setPath(document, timestamps.updatedBy, stamp.userId)
  }
}

/** An update with the change fields set (`$set` with dot paths, so the creation fields next to them stay). */
export function stampUpdate(update: Document, timestamps: Timestamps, stamp: WriteStamp, keepSent = false): Document {
  const set: Document = isPlainObject(update.$set) ? { ...update.$set } : {}
  if (!keepSent || set[timestamps.updatedAt] === undefined) {
    set[timestamps.updatedAt] = stamp.now
  }
  if (timestamps.updatedBy !== undefined && (!keepSent || set[timestamps.updatedBy] === undefined)) {
    set[timestamps.updatedBy] = stamp.userId
  }
  return { ...update, $set: set }
}

/** Registers the behaviour for the given declarations (stage `system`); `clock` for tests. The returned function removes it. */
export function registerTimestamps(context: MongocampContext, own: Set<MongocampCollectionDefinition>, clock: () => Date = () => new Date()): () => void {
  const timestampsFor = (collection: string): Timestamps | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) ? declared.behaviours.timestamps : undefined
  }
  const stampOf = (user: { userId: string }): WriteStamp => ({ now: clock(), userId: user.userId })
  const removers = [
    context.interceptors.on('document:beforeInsert', (event: WriteInterceptorPayloads['document:beforeInsert']) => {
      const timestamps = timestampsFor(event.collectionName)
      if (timestamps !== undefined) {
        const stamp = stampOf(event.user)
        const keepSent = preservesOnInsert(timestamps, event)
        for (const document of event.documents) {
          stampInsert(document, timestamps, stamp, keepSent)
        }
      }
    }, { stage: 'system' }),
    context.interceptors.on('document:beforeReplace', (event: WriteInterceptorPayloads['document:beforeReplace']) => {
      const timestamps = timestampsFor(event.collectionName)
      if (timestamps !== undefined) {
        stampReplace(event.document, timestamps, stampOf(event.user), preservesOnUpdate(timestamps, event))
      }
    }, { stage: 'system' }),
    context.interceptors.on('document:beforeUpdate', (event: WriteInterceptorPayloads['document:beforeUpdate']) => {
      const timestamps = timestampsFor(event.collectionName)
      if (timestamps !== undefined) {
        event.update = stampUpdate(event.update, timestamps, stampOf(event.user), preservesOnUpdate(timestamps, event))
      }
    }, { stage: 'system' }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}
