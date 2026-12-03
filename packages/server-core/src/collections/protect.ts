import type { Document } from 'mongodb'
import { isPlainObject } from '../bson/request'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import type { ResolvedBehaviours } from './behaviours'
import { changePaths, preservesOnInsert, preservesOnUpdate, preservesOwnerOnInsert, systemFields, timestampPaths } from './behaviours'
import type { DeclaredCollection, MongocampCollectionDefinition } from './declarations'
import { collectionOf } from './names'

/**
 * What clients may not write (2.3.0): the fields of behaviours (timestamps, owner, version, deleted mark) and the `protectedFields` of a
 * declaration. The guard runs first (stage `guard`), so before-hooks and Nitro hooks of the application can still set protected fields;
 * writes with the driver (`useMongocampCore()`, scripts) are not checked at all.
 *
 * - inserts: the fields are removed from the documents;
 * - replaces: the stored values are kept (protected fields at once, so the schema sees them; fields of behaviours again after the
 *   validation, which may strip fields the schema does not know);
 * - updates: operators on the fields or inside them are removed; an object set on a parent of a field of a behaviour is set field by field
 *   (`metaData: {...}` → `metaData.tags`, ...), so the fields of the behaviour stay.
 */

/** The paths of a declaration that clients cannot write: fields of behaviours first, then the protected fields. */
export function guardedPaths(behaviours: ResolvedBehaviours): { system: string[], protected: string[] } {
  return { system: systemFields(behaviours).map(entry => entry.path), protected: [...behaviours.protectedFields] }
}

function isAtOrBelow(path: string, guarded: string): boolean {
  return path === guarded || path.startsWith(`${guarded}.`)
}

/** The value at a dot path, undefined when a part is missing. */
export function getPath(document: Document, path: string): unknown {
  let current: unknown = document
  for (const segment of path.split('.')) {
    if (!isPlainObject(current) || !(segment in current)) {
      return undefined
    }
    current = current[segment]
  }
  return current
}

/** Sets the value at a dot path, creating the objects on the way (a value that is no object on the way is replaced). */
export function setPath(document: Document, path: string, value: unknown): void {
  const segments = path.split('.')
  let current: Document = document
  for (const segment of segments.slice(0, -1)) {
    if (!isPlainObject(current[segment])) {
      current[segment] = {}
    }
    current = current[segment] as Document
  }
  current[segments.at(-1)!] = value
}

/** Removes the value at a dot path; parents are left as they are. */
export function deletePath(document: Document, path: string): void {
  const segments = path.split('.')
  const parent = segments.length === 1 ? document : getPath(document, segments.slice(0, -1).join('.'))
  if (isPlainObject(parent)) {
    Reflect.deleteProperty(parent, segments.at(-1)!)
  }
}

/** A copy of a document without the guarded paths (nested objects copied where a path goes through them). */
export function stripDocument(document: Document, paths: readonly string[]): Document {
  const copy = structuredCloneObjects(document)
  for (const path of paths) {
    deletePath(copy, path)
  }
  return copy
}

/** Plain objects copied (deep), other values (ObjectId, Date, ...) shared. */
function structuredCloneObjects(value: Document): Document {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, isPlainObject(entry) ? structuredCloneObjects(entry) : entry]))
}

/** The fields of a nested object as dot paths below `prefix` (`{ a: { b: 1 } }` → `prefix.a.b`); arrays and BSON values are leaves. */
function flatten(value: Document, prefix: string): Array<[string, unknown]> {
  return Object.entries(value).flatMap(([key, entry]) => {
    const path = `${prefix}.${key}`
    return isPlainObject(entry) && Object.keys(entry).length > 0 ? flatten(entry, path) : [[path, entry] as [string, unknown]]
  })
}

/**
 * An update without the guarded paths: keys at or below a guarded path are removed; a `$set` of an object on a parent of a field of a
 * behaviour is set field by field, without the guarded fields; other operators on such a parent are removed.
 */
export function stripUpdate(update: Document, guarded: readonly string[], system: readonly string[], setOnly: readonly string[] = []): Document {
  const result: Document = {}
  for (const [operator, fields] of Object.entries(update)) {
    if (!operator.startsWith('$') || !isPlainObject(fields)) {
      result[operator] = fields
      continue
    }
    const kept: Document = {}
    for (const [path, value] of Object.entries(fields)) {
      if (guarded.some(entry => isAtOrBelow(path, entry)) || (operator !== '$set' && setOnly.some(entry => isAtOrBelow(path, entry)))) {
        continue
      }
      const parentOfSystem = system.some(entry => entry.startsWith(`${path}.`))
      if (!parentOfSystem) {
        kept[path] = value
      }
      else if (operator === '$set' && isPlainObject(value)) {
        for (const [subPath, subValue] of flatten(value, path)) {
          if (!guarded.some(entry => isAtOrBelow(subPath, entry))) {
            kept[subPath] = subValue
          }
        }
      }
    }
    if (Object.keys(kept).length > 0) {
      result[operator] = kept
    }
  }
  // an update that only touched guarded fields changes nothing (an empty $set is a valid no-op, an empty update document is not)
  return Object.keys(result).length > 0 ? result : { $set: {} }
}

/** The stored values of the fields of behaviours of a replaced document, put back by the stage `system` (keyed by the payload). */
const preservedSystemValues = new WeakMap<object, Array<[string, unknown]>>()

/** Registers the guard for the given declarations; the returned function removes it. */
export function registerGuard(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  const guardedFor = (collection: string): { declared: DeclaredCollection, system: string[], protected: string[], all: string[] } | undefined => {
    const declared = context.collections.resolve(context, collection)
    if (declared === undefined || !own.has(declared.definition)) {
      return undefined
    }
    const paths = guardedPaths(declared.behaviours)
    const all = [...paths.system, ...paths.protected]
    return all.length > 0 ? { declared, ...paths, all } : undefined
  }

  const removers = [
    context.interceptors.on('document:beforeInsert', (event: WriteInterceptorPayloads['document:beforeInsert']) => {
      const guard = guardedFor(event.collectionName)
      if (guard !== undefined) {
        // timestamps with preserveOnInsert: an administrator's insert keeps the values it sends (imports, restores)
        // and owner with preserveOnInsert the owner it sends
        const { timestamps, owner } = guard.declared.behaviours
        const kept = [
          ...(timestamps !== undefined && preservesOnInsert(timestamps, event) ? timestampPaths(timestamps) : []),
          ...(owner !== undefined && preservesOwnerOnInsert(owner, event) ? [owner.field] : []),
        ]
        const stripped = guard.all.filter(path => !kept.includes(path))
        event.documents = event.documents.map(document => stripDocument(document, stripped))
      }
    }, { stage: 'guard' }),

    context.interceptors.on('document:beforeReplace', async (event: WriteInterceptorPayloads['document:beforeReplace']) => {
      const guard = guardedFor(event.collectionName)
      if (guard === undefined) {
        return
      }
      const stored = await collectionOf(context.database, event.collectionName).findOne(event.filter, { projection: Object.fromEntries(guard.all.map(path => [path, 1])), ...(event.session !== undefined ? { session: event.session } : {}) })
      // timestamps with preserveOnUpdate (2.8.0): the change fields an administrator sends with keepTimestamps stay
      const { timestamps } = guard.declared.behaviours
      const kept = timestamps !== undefined && preservesOnUpdate(timestamps, event) ? changePaths(timestamps).filter(path => getPath(event.document, path) !== undefined) : []
      const document = stripDocument(event.document, guard.all.filter(path => !kept.includes(path)))
      for (const path of guard.protected) {
        const value = stored === null ? undefined : getPath(stored, path)
        if (value !== undefined) {
          setPath(document, path, value)
        }
      }
      if (stored !== null) {
        preservedSystemValues.set(event, guard.system.filter(path => !kept.includes(path)).map(path => [path, getPath(stored, path)] as [string, unknown]).filter(([, value]) => value !== undefined))
      }
      event.document = document
    }, { stage: 'guard' }),

    // registered before the behaviours of the stage system (they run after it and overwrite what they write)
    context.interceptors.on('document:beforeReplace', (event: WriteInterceptorPayloads['document:beforeReplace']) => {
      for (const [path, value] of preservedSystemValues.get(event) ?? []) {
        setPath(event.document, path, value)
      }
      preservedSystemValues.delete(event)
    }, { stage: 'system' }),

    context.interceptors.on('document:beforeUpdate', (event: WriteInterceptorPayloads['document:beforeUpdate']) => {
      const guard = guardedFor(event.collectionName)
      if (guard !== undefined) {
        // timestamps with preserveOnUpdate (2.8.0): a $set of the change fields an administrator sends with keepTimestamps stays
        const { timestamps } = guard.declared.behaviours
        const kept = timestamps !== undefined && preservesOnUpdate(timestamps, event) ? changePaths(timestamps) : []
        event.update = stripUpdate(event.update, guard.all.filter(path => !kept.includes(path)), guard.system, kept)
      }
    }, { stage: 'guard' }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}
