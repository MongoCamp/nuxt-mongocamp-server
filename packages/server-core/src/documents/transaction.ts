import type { ClientSession, ObjectId, TransactionOptions } from 'mongodb'
import type { EventName } from '../events/bus'
import type { MongocampContext } from '../context'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import type { ServerCollection, ServerCollectionOptions } from './server-collection'
import { createServerCollection } from './server-collection'
import type { DocumentService } from './service'

/**
 * Transactions in server code (2.10.0): several writes of server collections, all or nothing.
 *
 *   await server.transaction(async (tx) => {
 *     const orders = tx.collection('orders', { user: event.req })
 *     const stock = tx.collection('stock', { user: 'system' })
 *     await orders.insert({ item: 'book', qty: 1 })
 *     await stock.update(stockId, { count: 4 })
 *   })
 *
 * The collections are the server collections with the same rules (grants, scope, access rules, validation, behaviours), every read and
 * write in the session of the transaction. The events of the writes (`mongocamp:document:*`, audit, live updates) are published after
 * the commit only; an aborted transaction publishes nothing. 3.1.0: they are committed with the writes (`events/outbox.ts`), so a crash
 * after the commit publishes them at the next start. Transient errors are retried by the driver (`withTransaction`), so the
 * function may run more than once. Needs a replica set or a sharded cluster: otherwise 501 (`transactionsUnsupported`) — no silent
 * fallback to separate writes.
 */

export interface MongocampTransaction {
  /** A server collection in the transaction (the same options as `server.collection`). */
  collection: <T = Record<string, unknown>, I = T, Refs = Record<string, string>, Collections = Record<never, never>>(name: string, options: ServerCollectionOptions) => ServerCollection<T, I, Refs, Collections>
  /** The session, for driver calls of the application that take part (`{ session: tx.session }`). */
  readonly session: ClientSession
}

export function transactionsUnsupported(): MongocampError {
  return new MongocampError('transactions need a replica set or a sharded cluster', 501, ErrorCodes.transactionsUnsupported)
}

/**
 * Runs `body` with a document service bound to a new transaction (also the base of `POST /batch`); answers its result after the commit,
 * then publishes the events of the writes. 501 without transactions.
 */
export async function inTransaction<R>(context: MongocampContext, body: (service: DocumentService, session: ClientSession) => Promise<R>, options: TransactionOptions = {}): Promise<R> {
  if (!(await context.database.supportsTransactions())) {
    throw transactionsUnsupported()
  }
  await context.outbox.ensureCollection()
  const session = context.database.client.startSession()
  let deferred: Array<() => void> = []
  let events: Array<{ name: EventName, payload: unknown }> = []
  let outboxIds: ObjectId[] = []
  try {
    let result: R | undefined
    await session.withTransaction(async () => {
      // a retried attempt starts without the events of the attempt before
      deferred = []
      events = []
      result = await body(context.documents.withSession({ session, defer: (publish, event) => {
        deferred.push(publish)
        events.push(event)
      } }), session)
      // 3.1.0: the events are committed with the writes (outbox), a crash after the commit does not lose them
      outboxIds = await context.outbox.write(events, session)
    }, options)
    await context.outbox.dispatch(outboxIds, deferred)
    return result as R
  }
  finally {
    await session.endSession()
  }
}

/** Runs `body` in a transaction with server collections; answers its result after the commit. */
export function runTransaction<R>(context: MongocampContext, body: (transaction: MongocampTransaction) => Promise<R>, options: TransactionOptions = {}): Promise<R> {
  return inTransaction(context, (service, session) => body({
    session,
    collection: <T, I, Refs, Collections>(name: string, collectionOptions: ServerCollectionOptions) => createServerCollection<T, I, Refs, Collections>(context, name, collectionOptions, service),
  }), options)
}
