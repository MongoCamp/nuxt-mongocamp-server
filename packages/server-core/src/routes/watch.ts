import type { H3, H3Event } from 'h3'
import { createEventStream } from 'h3'
import type { ChangeStream, ChangeStreamDocument, Document } from 'mongodb'
import { MongoServerError } from 'mongodb'
import { convertFields } from '../bson/request'
import { documentToJson } from '../bson/response'
import { collectionOf, isReservedName } from '../collections/names'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { readScope } from '../documents/scope'
import { secretFieldsOf, withoutSecrets } from '../documents/secrets'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { filterParameter } from '../lucene'
import { filterOptions, pathParam, queryParams } from '../http/input'

/**
 * Live updates (2.3.0): `GET …/documents/watch` streams the changes of a collection as Server-Sent Events, scoped like every read
 * (`document:beforeRead`: owner, soft delete, apps) and by an optional Lucene `filter`:
 *
 * - `upsert` `{ id, document }`: a document that is (now) in the scope, inserted or changed;
 * - `remove` `{ id }`: a document that was deleted or left the scope (changed so that it no longer matches, soft deleted);
 * - `reset`: the stream could not resume where the client stopped (`Last-Event-ID` too old): the client loads the list again.
 *
 * Events are sent in the order of the changes and show the document as it is when the event is sent: in a fast series of changes of one
 * document an intermediate state can be skipped, the last event of a document is always its current state (what a live list needs).
 *
 * The `id` of every event is the resume token: a client that reconnects with `Last-Event-ID` gets the changes it missed. A comment every
 * 25 seconds keeps proxies from closing the connection. Change streams need a replica set or a sharded cluster: otherwise 501 (code
 * 5011), and the client of the module polls instead.
 */

export const HeartbeatMillis = 25_000
const ChangeStreamHistoryLost = 286

/** Whether the database has change streams (replica set or mongos), asked once per server. */
async function supportsChangeStreams(context: MongocampContext): Promise<boolean> {
  const hello = await context.database.db().admin().command({ hello: 1 })
  return typeof hello.setName === 'string' || hello.msg === 'isdbgrid'
}

export function registerWatchRoutes(app: H3, context: MongocampContext): void {
  const { auth, database, config } = context
  let support: Promise<boolean> | undefined
  const open = new Set<() => Promise<void>>()

  app.get('/mongodb/collections/:collectionName/documents/watch', async (event: H3Event) => {
    const collection = pathParam(event, 'collectionName')
    const user = await auth.requireCollection(event.req, collection, 'read')
    if (isReservedName(collection.split(':').at(-1)!, config.string(ConfigKeys.AuthPrefix))) {
      throw MongocampError.badRequest('the collection belongs to the server or to a bucket and cannot be watched')
    }
    support ??= supportsChangeStreams(context).catch(() => false)
    if (!(await support)) {
      throw new MongocampError('live updates need a replica set or a sharded cluster (change streams); the client polls instead', 501, ErrorCodes.changeStreamsUnsupported)
    }
    if (open.size >= config.number(ConfigKeys.WatchMaxStreams)) {
      throw new MongocampError('too many live updates are open in this instance (WATCH_MAX_STREAMS)', 503)
    }
    const params = queryParams(event)
    // 2.4.0: the references of each upsert are expanded like a read (a change of the referenced document sends no event)
    const refs = context.documents.refs(collection, params.getAll('expand').flatMap(value => value.split(',')))
    const scope = await readScope(context, user, collection, convertFields(filterParameter(params.get('filter'), filterOptions(params, config))), 'watch')
    const target = collectionOf(database, collection)
    const secrets = secretFieldsOf(database, collection)
    const lastEventId = event.req.headers.get('last-event-id')

    const stream = createEventStream(event)
    let changes: ChangeStream | undefined
    let closed = false
    const close = async () => {
      if (!closed) {
        closed = true
        open.delete(close)
        clearInterval(heartbeat)
        await changes?.close().catch(() => undefined)
        await stream.close().catch(() => undefined)
      }
    }
    open.add(close)
    const heartbeat = setInterval(() => {
      stream.pushComment('ping').catch(() => close())
    }, HeartbeatMillis)
    stream.onClosed(() => close())

    /** The event of a change: upsert when the document is in the scope, else remove. */
    const toEvent = async (change: ChangeStreamDocument): Promise<{ event: string, data: Document } | undefined> => {
      if (change.operationType === 'delete') {
        return { event: 'remove', data: { id: documentToJson({ v: change.documentKey._id }).v } }
      }
      if (change.operationType !== 'insert' && change.operationType !== 'update' && change.operationType !== 'replace') {
        return undefined
      }
      const document = change.fullDocument
      const id = documentToJson({ v: change.documentKey._id }).v
      if (document === undefined || document === null) {
        return { event: 'remove', data: { id } }
      }
      const inScope = Object.keys(scope).length === 0 || (await target.countDocuments({ $and: [{ _id: change.documentKey._id }, scope] }, { limit: 1 })) > 0
      if (!inScope) {
        return { event: 'remove', data: { id } }
      }
      const expanded = refs.length > 0 ? (await context.documents.expand(user, [document], refs))[0]! : document
      return { event: 'upsert', data: { id, document: withoutSecrets(documentToJson(expanded), secrets) } }
    }

    const start = (resumeAfter?: string) => {
      changes = target.watch([{ $match: { operationType: { $in: ['insert', 'update', 'replace', 'delete'] } } }], {
        fullDocument: 'updateLookup',
        ...(resumeAfter !== undefined ? { resumeAfter: { _data: resumeAfter } } : {}),
      })
      // one after another: the scope check is async, the events must keep the order of the changes. A client that does not keep up
      // (more than WATCH_QUEUE_MAX changes waiting, 2.5.0) gets `reset` and the stream ends: it loads again and reconnects.
      let queue = Promise.resolve()
      let waiting = 0
      let overflowed = false
      const queueMax = config.number(ConfigKeys.WatchQueueMax)
      changes.on('change', (change: ChangeStreamDocument) => {
        if (closed || overflowed) {
          return
        }
        if (queueMax > 0 && waiting >= queueMax) {
          overflowed = true
          stream.push({ event: 'reset', data: '{}' }).catch(() => undefined).finally(() => {
            close().catch(() => undefined)
          })
          return
        }
        waiting++
        queue = queue.then(async () => {
          const message = closed ? undefined : await toEvent(change)
          if (message !== undefined && !closed) {
            await stream.push({ id: (change._id as { _data: string })._data, event: message.event, data: JSON.stringify(message.data) })
          }
        }).catch(() => close()).finally(() => {
          waiting--
        })
      })
      changes.on('error', (error: unknown) => {
        if (error instanceof MongoServerError && error.code === ChangeStreamHistoryLost && !closed) {
          // the token is too old: the client loads again, the stream goes on from now
          stream.push({ event: 'reset', data: '{}' }).then(() => start()).catch(() => close())
          return
        }
        close().catch(() => undefined)
      })
    }
    start(lastEventId !== null && lastEventId !== '' ? lastEventId : undefined)
    // the first bytes go out at once, so the client knows that the stream is open (not awaited: nobody reads the stream before it is returned)
    stream.pushComment('open').catch(() => close())
    return stream
  })
}
