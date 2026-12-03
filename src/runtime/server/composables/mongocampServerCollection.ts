import type { AuthorizedUser, ServerCollection } from '@sfxcode/mongocamp-server-core'
import type { H3Event } from 'h3'
import type { MongocampCollectionName, MongocampDocument, MongocampDocumentInput, MongocampRefs } from '../../types/collections'
import { useMongocampCore } from '../mongocamp/core'

/**
 * The documents of a collection in a Nitro route (2.4.0), typed like `useMongocampCollection` in the browser and with the same rules as
 * the API: grants, read scope (owner, soft delete, hooks), validation, behaviours (timestamps, version, audit) and events.
 *
 *   export default defineEventHandler(async (event) => {
 *     const orders = useMongocampServerCollection('orders', { user: event })   // the caller of the request
 *     return orders.insert({ customer: 'Ada' })
 *   })
 *
 * `user`: the event (its credentials), a user id, an authorized user, or `'system'` (an administrator without grant checks and owner rules,
 * for jobs and seeds). Needs the embedded server.
 */

export interface ServerCollectionUserOptions {
  user: H3Event | string | AuthorizedUser | 'system'
  /** 2.8.0: updates and replaces keep the `updatedAt` / `updatedBy` they send where `timestamps.preserveOnUpdate` allows it (administrators). */
  keepTimestamps?: boolean
}

const methods = ['find', 'findPage', 'findById', 'count', 'insert', 'insertMany', 'replace', 'update', 'updateMany', 'remove', 'removeMany', 'restore', 'history'] as const

function isEvent(user: unknown): user is H3Event {
  return user !== null && typeof user === 'object' && 'req' in user && (user as { req: unknown }).req instanceof Request
}

export function useMongocampServerCollection<N extends MongocampCollectionName>(name: N, options: ServerCollectionUserOptions): ServerCollection<MongocampDocument<N>, MongocampDocumentInput<N>, MongocampRefs<N>, MongocampCollections>
export function useMongocampServerCollection<T = Record<string, unknown>, I = T>(name: string, options: ServerCollectionUserOptions): ServerCollection<T, I>
export function useMongocampServerCollection(name: string, options: ServerCollectionUserOptions): ServerCollection<Record<string, unknown>> {
  const user = isEvent(options.user) ? options.user.req : options.user
  let collection: Promise<ServerCollection<Record<string, unknown>>> | undefined
  const get = () => (collection ??= useMongocampCore().then(core => core.collection(name, { user, ...(options.keepTimestamps === true ? { keepTimestamps: true } : {}) })))
  const lazy = Object.fromEntries(methods.map(method => [method, (...args: unknown[]) => get().then(target => (target[method] as (...values: unknown[]) => unknown)(...args))]))
  return { name, ...lazy } as unknown as ServerCollection<Record<string, unknown>>
}
