import type { Document } from 'mongodb'
import { isPlainObject } from '../bson/request'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import { MongocampError } from '../http/errors'
import { readOptions } from '../documents/query'
import type { AccessRule } from './access'
import type { DeclaredCollection, MongocampCollectionDefinition } from './declarations'
import { systemFields } from './behaviours'
import { collectionOf } from './names'
import { deletePath, getPath, setPath } from './protect'

/**
 * The behaviour `drafts` (2.11.0): a document has a published state and a working copy. Readers get the published state only; documents
 * that were never published are hidden from them. Edits of a published document go to the working copy (`_draft`) until `publish` merges
 * it (validated like any write); `unpublish` makes the working copy the document again and hides it, `discard-draft` drops the working
 * copy. Editors read the working copies with `drafts=true` (the write grant and the `update` access rule, or `drafts.readers`).
 *
 * Stored fields: `_status` (`draft` | `published`), `_draft` (the pending changes: a patch of the fields that changed, `null` removes one;
 * or with `_draftReplace` the whole new document), `publishedAt`, `publishedBy`. The audit (with `audit`) records `publish`,
 * `unpublish` and `discardDraft`.
 */

export interface DraftsOptions {
  /** Who reads the working copies (`drafts=true`), besides the write grant; default the `update` access rule of the collection. */
  readers?: AccessRule
}

export interface ResolvedDrafts {
  readers?: AccessRule
}

export const DraftFields = {
  status: '_status',
  draft: '_draft',
  replace: '_draftReplace',
  publishedAt: 'publishedAt',
  publishedBy: 'publishedBy',
} as const

/** The fields of the working copy: hidden from every answer but the reads of editors with `drafts=true`. */
export const DraftPaths: readonly string[] = [DraftFields.draft, DraftFields.replace]

export type DraftStatus = 'draft' | 'published'

/** Resolves the flag `drafts`. */
export function resolveDrafts(flag: unknown): ResolvedDrafts | undefined {
  if (flag === undefined || flag === false) {
    return undefined
  }
  if (flag === true) {
    return {}
  }
  if (!isPlainObject(flag)) {
    throw new TypeError('drafts must be true or { readers }')
  }
  const unknown = Object.keys(flag).filter(key => key !== 'readers')
  if (unknown.length > 0) {
    throw new Error(`drafts has unknown options ${unknown.join(', ')} (known: readers)`)
  }
  const readers = flag.readers
  if (readers !== undefined && typeof readers !== 'boolean' && typeof readers !== 'function' && !(Array.isArray(readers) && readers.every(role => typeof role === 'string'))) {
    throw new Error('drafts.readers must be true, false, a list of role names or a function')
  }
  return readers !== undefined ? { readers: readers as AccessRule } : {}
}

/** A deep merge of a patch: objects are merged, other values replace, `null` removes the field. */
export function applyPatch(base: Document, patch: Document): Document {
  const removed = new Set(Object.entries(patch).filter(([, value]) => value === null).map(([key]) => key))
  const result: Document = Object.fromEntries(Object.entries(base).filter(([key]) => !removed.has(key)))
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      continue
    }
    else if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = applyPatch(result[key] as Document, value)
    }
    else {
      result[key] = value
    }
  }
  return result
}

/** The paths of the fields the behaviours of a collection write (timestamps, version, owner, ...), the drafts fields included. */
function systemPathsOf(declared: DeclaredCollection): string[] {
  return systemFields(declared.behaviours).map(field => field.path)
}

/**
 * The working copy of a stored document: its published state with the pending changes, without the drafts fields of the copy. A document
 * without changes is answered as it is.
 */
export function workingCopy(declared: DeclaredCollection, stored: Document): Document {
  const draft = stored[DraftFields.draft] as Document | undefined
  const { [DraftFields.draft]: _draft, [DraftFields.replace]: _replace, ...base } = stored
  if (!isPlainObject(draft)) {
    return base
  }
  if (stored[DraftFields.replace] === true) {
    const system: Document = { _id: stored._id }
    for (const path of systemPathsOf(declared)) {
      const value = getPath(stored, path)
      if (value !== undefined) {
        setPath(system, path, value)
      }
    }
    return { ...system, ...draft }
  }
  return applyPatch(base, draft)
}

const ContentOperators = new Set(['$set', '$unset'])

/** Whether a path is a field of a behaviour (also inside one). */
function isSystemPath(path: string, system: readonly string[]): boolean {
  return system.some(entry => path === entry || path.startsWith(`${entry}.`) || entry.startsWith(`${path}.`))
}

/**
 * An operator update of a published document as an update of its working copy: `$set` of content fields goes to `_draft.<field>`, `$unset`
 * becomes `null` in the copy; the fields of behaviours (`updatedAt`, the version) stay on the document. Other operators on content fields
 * cannot be applied to a patch (400).
 */
export function draftUpdate(update: Document, system: readonly string[]): Document {
  const result: Document = {}
  const add = (operator: string, path: string, value: unknown) => {
    result[operator] = { ...(result[operator] as Document | undefined), [path]: value }
  }
  for (const [operator, fields] of Object.entries(update)) {
    if (!isPlainObject(fields)) {
      result[operator] = fields
      continue
    }
    for (const [path, value] of Object.entries(fields)) {
      if (isSystemPath(path, system) || path === '_id') {
        add(operator, path, value)
      }
      else if (!ContentOperators.has(operator)) {
        throw MongocampError.badRequest(`${operator} cannot change ${path} of a published document of a collection with drafts; set the new value`)
      }
      else {
        add('$set', `${DraftFields.draft}.${path}`, operator === '$unset' ? null : value)
      }
    }
  }
  return result
}

/** The read scope of the readers: documents that were published. */
export const PublishedScope: Document = { [DraftFields.status]: { $ne: 'draft' } }

/** Registers the behaviour for the given declarations; `clock` for tests. The returned function removes it. */
export function registerDrafts(context: MongocampContext, own: Set<MongocampCollectionDefinition>, clock: () => Date = () => new Date()): () => void {
  const declaredFor = (collection: string): DeclaredCollection | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) && declared.behaviours.drafts !== undefined ? declared : undefined
  }
  const stored = (collection: string, filter: Document, session: WriteInterceptorPayloads['document:beforeRead']['session']) =>
    collectionOf(context.database, collection).findOne(filter, { ...readOptions, ...(session !== undefined ? { session } : {}) })

  const removers = [
    // readers never see documents that were never published (or were unpublished); writes and editors with drafts=true do
    context.interceptors.on('document:beforeRead', (event: WriteInterceptorPayloads['document:beforeRead']) => {
      if (declaredFor(event.collectionName) !== undefined && event.drafts !== true && event.operation !== 'write' && event.operation !== 'restore') {
        event.scopes.push(PublishedScope)
      }
    }),

    // a new document is a draft until it is published
    context.interceptors.on('document:beforeInsert', (event: WriteInterceptorPayloads['document:beforeInsert']) => {
      if (declaredFor(event.collectionName) !== undefined) {
        event.documents = event.documents.map(document => ({ ...document, [DraftFields.status]: 'draft' }))
      }
    }, { stage: 'system' }),

    context.interceptors.on('document:beforeReplace', async (event: WriteInterceptorPayloads['document:beforeReplace']) => {
      const declared = declaredFor(event.collectionName)
      if (declared === undefined) {
        return
      }
      const document = event.document
      if (event.draft === 'publish') {
        document[DraftFields.status] = 'published'
        document[DraftFields.publishedAt] = clock()
        document[DraftFields.publishedBy] = event.user.userId
        deletePath(document, DraftFields.draft)
        deletePath(document, DraftFields.replace)
        return
      }
      if (event.draft === 'unpublish') {
        document[DraftFields.status] = 'draft'
        deletePath(document, DraftFields.draft)
        deletePath(document, DraftFields.replace)
        return
      }
      if (event.draft === 'discard') {
        deletePath(document, DraftFields.draft)
        deletePath(document, DraftFields.replace)
        return
      }
      const current = await stored(event.collectionName, event.filter, event.session)
      if (current === null || current[DraftFields.status] !== 'published') {
        // a draft (never published or unpublished): the document itself is the working copy
        return
      }
      // a published document: the new content becomes the working copy, the published fields stay; the fields of behaviours
      // (updatedAt, version) are the new ones
      const system = systemPathsOf(declared)
      const content: Document = { ...document }
      delete content._id
      for (const path of system) {
        deletePath(content, path)
      }
      const replacement: Document = { ...current }
      for (const path of system.filter(entry => !DraftPaths.includes(entry) && entry !== DraftFields.status)) {
        const value = getPath(document, path)
        if (value !== undefined) {
          setPath(replacement, path, value)
        }
      }
      // the _id as the replace sends it (the service checks that it is unchanged)
      if ('_id' in document) {
        replacement._id = document._id
      }
      else {
        delete replacement._id
      }
      replacement[DraftFields.draft] = content
      replacement[DraftFields.replace] = true
      event.document = replacement
    }, { stage: 'system' }),

    context.interceptors.on('document:beforeUpdate', async (event: WriteInterceptorPayloads['document:beforeUpdate']) => {
      const declared = declaredFor(event.collectionName)
      if (declared === undefined) {
        return
      }
      const system = systemPathsOf(declared)
      if (event.many) {
        const content = Object.values(event.update).some(fields => isPlainObject(fields) && Object.keys(fields).some(path => !isSystemPath(path, system)))
        const published = content && (await collectionOf(context.database, event.collectionName).countDocuments({ $and: [event.filter, { [DraftFields.status]: 'published' }] }, { limit: 1, ...(event.session !== undefined ? { session: event.session } : {}) })) > 0
        if (published) {
          throw MongocampError.badRequest(`an update of many documents of ${event.collectionName} would change published documents (drafts): update them one by one`)
        }
        return
      }
      const current = await stored(event.collectionName, event.filter, event.session)
      if (current !== null && current[DraftFields.status] === 'published') {
        event.update = draftUpdate(event.update, system)
      }
    }, { stage: 'system' }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}
