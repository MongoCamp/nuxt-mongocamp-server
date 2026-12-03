import type { ServerCollection } from '@sfxcode/mongocamp-server-core'
import type { ClientSession, TransactionOptions } from 'mongodb'
import type { MongocampCollectionName, MongocampDocument, MongocampDocumentInput, MongocampRefs } from '../../types/collections'
import { useMongocampCore } from '../mongocamp/core'
import type { ServerCollectionUserOptions } from './mongocampServerCollection'

/**
 * Several writes in one transaction in a Nitro route (2.10.0): all or nothing, with the rules of the API. The events of the writes are
 * published after the commit. Needs the embedded server on a replica set (501 otherwise).
 *
 *   export default defineEventHandler(event => useMongocampTransaction(async (tx) => {
 *     const order = await tx.collection('orders', { user: event }).insert({ item: 'book', qty: 1 })
 *     await tx.collection('stock', { user: 'system' }).updateMany({ item: 'book' }, { reserved: true })
 *     return order
 *   }))
 */
export interface MongocampTypedTransaction {
  collection: (<N extends MongocampCollectionName>(name: N, options: ServerCollectionUserOptions) => ServerCollection<MongocampDocument<N>, MongocampDocumentInput<N>, MongocampRefs<N>, MongocampCollections>)
    & (<T = Record<string, unknown>, I = T>(name: string, options: ServerCollectionUserOptions) => ServerCollection<T, I>)
  readonly session: ClientSession
}

function userOf(user: ServerCollectionUserOptions['user']) {
  return user !== null && typeof user === 'object' && 'req' in user && (user as { req: unknown }).req instanceof Request ? (user as { req: Request }).req : user as Exclude<ServerCollectionUserOptions['user'], { req: Request }>
}

export async function useMongocampTransaction<R>(body: (transaction: MongocampTypedTransaction) => Promise<R>, options?: TransactionOptions): Promise<R> {
  const core = await useMongocampCore()
  return core.transaction(transaction => body({
    session: transaction.session,
    collection: ((name: string, collectionOptions: ServerCollectionUserOptions) => transaction.collection(name, {
      user: userOf(collectionOptions.user),
      ...(collectionOptions.keepTimestamps === true ? { keepTimestamps: true } : {}),
    })) as MongocampTypedTransaction['collection'],
  }), options)
}
