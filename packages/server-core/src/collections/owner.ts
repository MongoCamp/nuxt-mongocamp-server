import type { Document } from 'mongodb'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import type { ResolvedBehaviours } from './behaviours'
import type { MongocampCollectionDefinition } from './declarations'
import { getPath, setPath } from './protect'
import { preservesOwnerOnInsert } from './behaviours'

/**
 * The behaviour `owner` (2.3.0): every document belongs to the user who created it. Only the owner changes, replaces, deletes and restores
 * it; reads follow `read` — `own` (default) the owner only, `all` everybody with the read grant, or a function of the application.
 * A document of someone else is answered like a missing one (404), so nobody learns which ids exist. Administrators read and write every
 * document (`adminBypass`, default true). The collection grants still apply first: owner rules narrow them, never widen them.
 *
 * The owner field is the `createdBy` field of `timestamps` when set (written there), else `owner` (written here, on insert).
 */

type Owner = NonNullable<ResolvedBehaviours['owner']>

/** The condition of the documents of a user. */
export function ownedBy(owner: Owner, userId: string): Document {
  return { [owner.field]: userId }
}

/** Registers the behaviour for the given declarations. The returned function removes it. */
export function registerOwner(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  const declaredFor = (collection: string): { owner: Owner, behaviours: ResolvedBehaviours } | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) && declared.behaviours.owner !== undefined
      ? { owner: declared.behaviours.owner, behaviours: declared.behaviours }
      : undefined
  }
  const removers = [
    // the owner of a new document; with timestamps.createdBy as owner field that behaviour writes it
    context.interceptors.on('document:beforeInsert', (event: WriteInterceptorPayloads['document:beforeInsert']) => {
      const found = declaredFor(event.collectionName)
      if (found !== undefined && found.owner.field !== found.behaviours.timestamps?.createdBy) {
        // preserveOnInsert (2.7.0): an administrator's insert keeps the owner it sends
        const keepSent = preservesOwnerOnInsert(found.owner, event)
        for (const document of event.documents) {
          if (!keepSent || getPath(document, found.owner.field) === undefined) {
            setPath(document, found.owner.field, event.user.userId)
          }
        }
      }
    }, { stage: 'system' }),

    // a replaced document stored before the behaviour (without owner) becomes the caller's, like a new one
    context.interceptors.on('document:beforeReplace', (event: WriteInterceptorPayloads['document:beforeReplace']) => {
      const found = declaredFor(event.collectionName)
      if (found !== undefined && getPath(event.document, found.owner.field) === undefined) {
        setPath(event.document, found.owner.field, event.user.userId)
      }
    }, { stage: 'system' }),

    context.interceptors.on('document:beforeRead', async (event: WriteInterceptorPayloads['document:beforeRead']) => {
      const found = declaredFor(event.collectionName)
      if (found === undefined || (found.owner.adminBypass && event.isAdmin === true)) {
        return
      }
      const isWrite = event.operation === 'write' || event.operation === 'restore'
      if (isWrite || found.owner.read === 'own') {
        event.scopes.push(ownedBy(found.owner, event.user.userId))
      }
      else if (typeof found.owner.read === 'function') {
        event.scopes.push(await found.owner.read({ user: event.user, collectionName: event.collectionName }))
      }
    }, { stage: 'system' }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}
