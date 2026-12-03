import type { ClientSession, Document } from 'mongodb'
import { isPlainObject } from '../bson/request'
import { documentToJson } from '../bson/response'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { secretFieldsOf, withoutSecrets } from '../documents/secrets'
import type { ResolvedBehaviours } from './behaviours'
import type { MongocampCollectionDefinition } from './declarations'
import { collectionOf } from './names'
import { getPath, setPath, stripDocument } from './protect'
import { deniedFieldPaths } from './access'
import type { UserInformation } from '../auth/model'

/**
 * The behaviour `versioned` (2.3.0): a replace or partial update that sends the version of the document it is based on only succeeds when
 * the document still has that version; otherwise it answers 409 with the stored document (`current`) instead of overwriting the change of
 * someone else. In the same write, no read-then-write race.
 *
 * - mode `counter`: a number (`_v`), 0 on insert, increased by every write (also updateMany, soft delete and restore);
 * - mode `timestamp`: the `updatedAt` field of `timestamps` is the version (no extra field);
 * - without version in the request the write is not checked (last write wins) — unless `required`, then 428.
 *
 * The version a client sends is taken before the guard removes it (it is never stored as sent).
 */

type Versioned = NonNullable<ResolvedBehaviours['versioned']>

/** The version in a replacing document. */
export function versionInDocument(document: Document, versioned: Versioned): unknown {
  return getPath(document, versioned.field)
}

/** The version in an update (`$set` of the path, or of an object above it). */
export function versionInUpdate(update: Document, versioned: Versioned): unknown {
  const set = update.$set
  if (!isPlainObject(set)) {
    return undefined
  }
  if (versioned.field in set) {
    return set[versioned.field]
  }
  const parent = Object.keys(set).find(key => versioned.field.startsWith(`${key}.`))
  return parent === undefined || !isPlainObject(set[parent]) ? undefined : getPath(set[parent], versioned.field.slice(parent.length + 1))
}

/** The filter with the version condition. */
export function withVersion(filter: Document, versioned: Versioned, version: unknown): Document {
  const condition = { [versioned.field]: version }
  return Object.keys(filter).length === 0 ? condition : { $and: [filter, condition] }
}

/** An update with the increase of the counter (mode `counter`; the timestamp mode needs nothing, timestamps writes the new version). */
export function withIncrement(update: Document, versioned: Versioned): Document {
  if (versioned.mode !== 'counter') {
    return update
  }
  const inc: Document = isPlainObject(update.$inc) ? { ...update.$inc } : {}
  inc[versioned.field] = 1
  return { ...update, $inc: inc }
}

/** The number of a stored counter (the API stores whole numbers as Long, the driver may answer Int32 or a number). */
function counterValue(value: unknown): number {
  const number = typeof value === 'number' ? value : Number((value as { valueOf?: () => unknown } | undefined)?.valueOf?.() ?? Number.NaN)
  return Number.isFinite(number) ? number : -1
}

/** The versions that clients sent, taken before the guard removes them; keyed by the payload. */
const sentVersions = new WeakMap<object, unknown>()

function declaredVersioned(context: MongocampContext, own: Set<MongocampCollectionDefinition>, collection: string): Versioned | undefined {
  const declared = context.collections.resolve(context, collection)
  return declared !== undefined && own.has(declared.definition) ? declared.behaviours.versioned : undefined
}

/**
 * Takes the version a client sent (stage `guard`, registered before the guard that removes it). The returned function removes it.
 */
export function registerVersionCapture(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  const required = (versioned: Versioned, version: unknown): void => {
    if (versioned.required && (version === undefined || version === null)) {
      throw new MongocampError(`send the version (${versioned.field}) of the document you changed`, 428, ErrorCodes.versionRequired)
    }
  }
  const removers = [
    context.interceptors.on('document:beforeReplace', (event: WriteInterceptorPayloads['document:beforeReplace']) => {
      const versioned = declaredVersioned(context, own, event.collectionName)
      if (versioned !== undefined) {
        const version = versionInDocument(event.document, versioned)
        required(versioned, version)
        sentVersions.set(event, version)
      }
    }, { stage: 'guard' }),
    context.interceptors.on('document:beforeUpdate', (event: WriteInterceptorPayloads['document:beforeUpdate']) => {
      const versioned = declaredVersioned(context, own, event.collectionName)
      if (versioned !== undefined && !event.many) {
        const version = versionInUpdate(event.update, versioned)
        required(versioned, version)
        sentVersions.set(event, version)
      }
    }, { stage: 'guard' }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}

/**
 * Writes the versions (stage `system`, registered after the guard and timestamps): 0 on insert, the condition on the sent version and the
 * increase on replace and update, a 409 with the stored document when the version is outdated. The returned function removes it.
 */
export function registerVersioned(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  /** 409 when the document of the filter without the version exists: then the version was outdated. */
  const conflictCheck = (collection: string, filter: Document, identity: { user: UserInformation, isAdmin?: boolean, session?: ClientSession }) => async (): Promise<void> => {
    const found = await collectionOf(context.database, collection).findOne(filter, identity.session !== undefined ? { session: identity.session } : {})
    if (found !== null) {
      const secrets = secretFieldsOf(context.database, collection)
      // 2.10.0: without the fields the user may not read (field rules)
      const hidden = await deniedFieldPaths(context.collections.resolve(context, collection), { user: identity.user, isAdmin: identity.isAdmin === true }, collection, 'read')
      const stored = hidden.length > 0 ? stripDocument(found, hidden) : found
      throw MongocampError.versionConflict(withoutSecrets(documentToJson(stored), secrets), withoutSecrets(stored, secrets))
    }
  }
  const removers = [
    context.interceptors.on('document:beforeInsert', (event: WriteInterceptorPayloads['document:beforeInsert']) => {
      const versioned = declaredVersioned(context, own, event.collectionName)
      if (versioned?.mode === 'counter') {
        for (const document of event.documents) {
          setPath(document, versioned.field, 0)
        }
      }
    }, { stage: 'system' }),

    context.interceptors.on('document:beforeReplace', (event: WriteInterceptorPayloads['document:beforeReplace']) => {
      const versioned = declaredVersioned(context, own, event.collectionName)
      if (versioned === undefined) {
        return
      }
      const sent = sentVersions.get(event)
      sentVersions.delete(event)
      if (versioned.mode === 'counter') {
        // the guard put the stored counter back; based on the sent version when there is one
        const base = sent !== undefined && sent !== null ? counterValue(sent) : counterValue(getPath(event.document, versioned.field))
        setPath(event.document, versioned.field, base + 1)
      }
      if (sent !== undefined && sent !== null) {
        event.onNoMatch = conflictCheck(event.collectionName, event.filter, event)
        event.filter = withVersion(event.filter, versioned, sent)
      }
    }, { stage: 'system' }),

    context.interceptors.on('document:beforeUpdate', (event: WriteInterceptorPayloads['document:beforeUpdate']) => {
      const versioned = declaredVersioned(context, own, event.collectionName)
      if (versioned === undefined) {
        return
      }
      event.update = withIncrement(event.update, versioned)
      const sent = sentVersions.get(event)
      sentVersions.delete(event)
      if (sent !== undefined && sent !== null) {
        event.onNoMatch = conflictCheck(event.collectionName, event.filter, event)
        event.filter = withVersion(event.filter, versioned, sent)
      }
    }, { stage: 'system' }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}
