import type { Document } from 'mongodb'
import { ObjectId } from 'mongodb'
import { isPlainObject } from '../bson/request'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import { bucketOf, deleteFile, filesCollection } from '../gridfs/files'
import { deleteVariants } from '../gridfs/variants'
import { MongocampError } from '../http/errors'
import type { DeclaredCollection, MongocampCollectionDefinition } from './declarations'
import { getPath } from './protect'
import type { ResolvedRef } from './refs'

/**
 * File references of declared collections (2.11.0, `refs: { avatarId: { bucket: 'avatars' } }`): with `validateRefs` a write is refused
 * (400) when a referenced file does not exist; `onDelete: 'delete-file'` deletes the files of a document that is deleted for good (a soft
 * delete keeps them; documents removed by the purge index of soft delete are deleted by MongoDB itself, without an event, and keep them).
 */

function fileRefsOf(declared: DeclaredCollection | undefined): ResolvedRef[] {
  return declared?.refs.filter(ref => ref.bucket !== undefined) ?? []
}

/** The ids of a reference value (one or an array; text of 24 hex digits is an ObjectId). */
function idsOf(value: unknown): unknown[] {
  return (Array.isArray(value) ? value : [value])
    .filter(id => id !== undefined && id !== null)
    .map(id => (typeof id === 'string' && /^[0-9a-f]{24}$/i.test(id) ? new ObjectId(id) : id))
}

/** The values the write sets at the paths of the file references: a document, or the `$set` of an operator update. */
function referenced(refs: ResolvedRef[], documents: Document[], update?: Document): Array<{ ref: ResolvedRef, ids: unknown[] }> {
  const set = isPlainObject(update?.$set) ? update.$set : undefined
  return refs.flatMap((ref) => {
    const values = update !== undefined ? (set !== undefined && ref.field in set ? [set[ref.field]] : []) : documents.map(document => getPath(document, ref.field))
    const ids = values.flatMap(idsOf)
    return ids.length > 0 ? [{ ref, ids }] : []
  })
}

export function registerFileRefs(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  const declaredFor = (collection: string): DeclaredCollection | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) && fileRefsOf(declared).length > 0 ? declared : undefined
  }
  const check = async (event: { collectionName: string, session?: WriteInterceptorPayloads['document:beforeInsert']['session'] }, documents: Document[], update?: Document) => {
    const declared = declaredFor(event.collectionName)
    if (declared?.definition.validateRefs !== true) {
      return
    }
    for (const { ref, ids } of referenced(fileRefsOf(declared), documents, update)) {
      const unique = [...new Map(ids.map(id => [String(id), id])).values()]
      const found = await filesCollection(bucketOf(context.database, ref.bucket!)).countDocuments({ _id: { $in: unique as ObjectId[] } }, event.session !== undefined ? { session: event.session } : {})
      if (found < unique.length) {
        throw MongocampError.validation([{ path: ref.field, message: `references a file that does not exist in the bucket ${ref.bucket}` }], `${ref.field} references a missing file`)
      }
    }
  }
  const removers = [
    context.interceptors.on('document:beforeInsert', event => check(event, event.documents), { stage: 'validate' }),
    context.interceptors.on('document:beforeReplace', event => check(event, [event.document]), { stage: 'validate' }),
    context.interceptors.on('document:beforeUpdate', event => check(event, [], event.update), { stage: 'validate' }),
    context.events.on('document:delete', async (event) => {
      if (event.softDeleted === true) {
        return
      }
      const refs = fileRefsOf(declaredFor(event.collectionName)).filter(ref => ref.onDelete === 'delete-file')
      for (const { ref, ids } of referenced(refs, event.oldValues)) {
        const bucket = bucketOf(context.database, ref.bucket!)
        for (const id of ids) {
          if (id instanceof ObjectId) {
            await deleteFile(bucket, id).catch(error => context.logger.error(`[mongocamp] the file ${id.toHexString()} of ${event.collectionName}.${ref.field} could not be deleted`, error))
            await deleteVariants(bucket, id).catch(() => undefined)
          }
        }
      }
    }, { collections: collection => fileRefsOf(declaredFor(collection)).some(ref => ref.onDelete === 'delete-file') }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}
