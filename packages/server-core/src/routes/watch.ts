import type { H3, H3Event } from 'h3'
import { createEventStream } from 'h3'
import type { ChangeStream, ChangeStreamDocument, Document } from 'mongodb'
import { MongoServerError } from 'mongodb'
import { convertFields } from '../bson/request'
import { documentToJson } from '../bson/response'
import { collectionOf, isReservedName } from '../collections/names'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { readOptions } from '../documents/query'
import { readScope } from '../documents/scope'
import { secretFieldsOf, withoutSecrets } from '../documents/secrets'
import { withoutHidden } from '../documents/field-access'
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

/** At most this many documents get an `upsert` for one change of a referenced document (2.10.0, `followRefs`); more send `refresh`. */
export const MaxFollowedDocuments = 100

function booleanParam(value: string | null): boolean {
  return value === 'true'
}
const ChangeStreamHistoryLost = 286

/** How long a "no change streams" answer is kept (2.5.0): a replica set that is started later is found without a restart. */
export const ChangeStreamProbeRetryMillis = 30_000

/** A resume token as the server sends it in the `id` of an event (hex); anything else in `Last-Event-ID` is not passed to the driver. */
const resumeTokenPattern = /^[0-9a-f]{2,2048}$/i

/** Whether the database has change streams (replica set or mongos). */
async function supportsChangeStreams(context: MongocampContext): Promise<boolean> {
  const hello = await context.database.db().admin().command({ hello: 1 })
  return typeof hello.setName === 'string' || hello.msg === 'isdbgrid'
}

/**
 * The probe of a server: a positive answer is kept, a negative one (or a failed probe) for `ChangeStreamProbeRetryMillis` (2.5.0; before,
 * a standalone server at the first request meant no live updates until the restart).
 */
export function changeStreamProbe(probe: () => Promise<boolean>, now: () => number = Date.now): () => Promise<boolean> {
  let cached: { result: Promise<boolean>, at: number } | undefined
  return () => {
    if (cached === undefined) {
      cached = { result: probe().catch(() => false), at: now() }
      return cached.result
    }
    const current = cached
    return current.result.then((supported) => {
      if (!supported && now() - current.at >= ChangeStreamProbeRetryMillis && cached === current) {
        cached = { result: probe().catch(() => false), at: now() }
        return cached.result
      }
      return supported
    })
  }
}

/** The open streams of each server: `server.close()` ends them before the database is closed (2.5.0). */
const openStreams = new WeakMap<MongocampContext, Set<() => Promise<void>>>()

/** Ends every live update of a server: the clients get the end of the stream, the change streams are closed. */
export async function closeWatches(context: MongocampContext): Promise<void> {
  const open = openStreams.get(context)
  if (open !== undefined) {
    await Promise.allSettled([...open].map(close => close()))
  }
}

export function registerWatchRoutes(app: H3, context: MongocampContext): void {
  const { auth, database, config } = context
  const support = changeStreamProbe(() => supportsChangeStreams(context))
  const open = new Set<() => Promise<void>>()
  openStreams.set(context, open)

  app.get('/mongodb/collections/:collectionName/documents/watch', async (event: H3Event) => {
    const collection = pathParam(event, 'collectionName')
    const user = await auth.requireCollection(event.req, collection, 'read')
    if (isReservedName(collection.split(':').at(-1)!, config.string(ConfigKeys.AuthPrefix))) {
      throw MongocampError.badRequest('the collection belongs to the server or to a bucket and cannot be watched')
    }
    if (!(await support())) {
      throw new MongocampError('live updates need a replica set or a sharded cluster (change streams); the client polls instead', 501, ErrorCodes.changeStreamsUnsupported)
    }
    if (open.size >= config.number(ConfigKeys.WatchMaxStreams)) {
      throw new MongocampError('too many live updates are open in this instance (WATCH_MAX_STREAMS)', 503)
    }
    const params = queryParams(event)
    // 2.4.0: the references of each upsert are expanded like a read (a change of the referenced document sends no event)
    const refs = context.documents.refs(collection, params.getAll('expand').flatMap(value => value.split(',')))
    const clientFilter = convertFields(filterParameter(params.get('filter'), filterOptions(params, config, context.collections.refFields(context, collection))))
    const scope = await readScope(context, user, collection, clientFilter, 'watch')
    const target = collectionOf(database, collection)
    const secrets = secretFieldsOf(database, collection)
    // 2.10.0: the fields the user may not read (field rules); a filter on them is refused
    const hidden = await context.documents.hidden(user, collection, clientFilter)
    const lastEventId = event.req.headers.get('last-event-id')?.trim() ?? ''
    // 2.5.0: a Last-Event-ID that is no resume token of this server is not given to the driver (which answered 500): the stream starts now
    // and the client gets `reset` to load the list again
    const resumable = resumeTokenPattern.test(lastEventId)

    const stream = createEventStream(event)
    let changes: ChangeStream | undefined
    // 2.10.0: the change streams of the referenced collections (followRefs)
    const followers: ChangeStream[] = []
    let closed = false
    const close = async () => {
      if (!closed) {
        closed = true
        open.delete(close)
        clearInterval(heartbeat)
        await changes?.close().catch(() => undefined)
        await Promise.all(followers.map(follower => follower.close().catch(() => undefined)))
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
        // 3.0.0 (security review L2): a new document outside the scope was never in the list of this client, nothing to remove (an
        // update or delete still sends remove: the document may have left the scope)
        return change.operationType === 'insert' ? undefined : { event: 'remove', data: { id } }
      }
      const visible = withoutHidden(document, hidden)
      const expanded = refs.length > 0 ? (await context.documents.expand(user, [visible], refs))[0]! : visible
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
        // the token is too old, or (2.5.0) a well-formed token that the database does not accept: start now, the client loads again
        const badToken = resumeAfter !== undefined && error instanceof MongoServerError && error.code !== ChangeStreamHistoryLost
        if (badToken && !closed) {
          stream.push({ event: 'reset', data: '{}' }).then(() => start()).catch(() => close())
          return
        }
        if (error instanceof MongoServerError && error.code === ChangeStreamHistoryLost && !closed) {
          // the token is too old: the client loads again, the stream goes on from now
          stream.push({ event: 'reset', data: '{}' }).then(() => start()).catch(() => close())
          return
        }
        close().catch(() => undefined)
      })
    }
    if (lastEventId !== '' && !resumable) {
      stream.push({ event: 'reset', data: '{}' }).catch(() => close())
    }
    start(resumable ? lastEventId : undefined)
    // 2.10.0 (opt-in `followRefs=true`): a change of a referenced document sends `upsert` for the documents of the stream that refer to it,
    // expanded again; more than `MaxFollowedDocuments` send `refresh` (the client loads again). These events carry no id: resuming
    // follows the changes of the collection itself.
    if (booleanParam(params.get('followRefs')) && refs.length > 0) {
      let followQueue = Promise.resolve()
      for (const ref of refs) {
        const follower = collectionOf(database, ref.collection).watch([{ $match: { operationType: { $in: ['update', 'replace', 'delete'] } } }])
        followers.push(follower)
        follower.on('change', (change: ChangeStreamDocument) => {
          if (closed || !('documentKey' in change)) {
            return
          }
          const changedId = change.documentKey._id
          followQueue = followQueue.then(async () => {
            const referring = await target.find({ $and: [{ [ref.field]: changedId }, scope] }, readOptions).limit(MaxFollowedDocuments + 1).toArray()
            if (closed || referring.length === 0) {
              return
            }
            if (referring.length > MaxFollowedDocuments) {
              await stream.push({ event: 'refresh', data: '{}' })
              return
            }
            for (const document of referring) {
              const visible = withoutHidden(document, hidden)
              const expanded = (await context.documents.expand(user, [visible], refs))[0]!
              await stream.push({ event: 'upsert', data: JSON.stringify({ id: documentToJson({ v: document._id }).v, document: withoutSecrets(documentToJson(expanded), secrets) }) })
            }
          }).catch(() => close())
        })
        follower.on('error', () => {
          close().catch(() => undefined)
        })
      }
    }
    // the first bytes go out at once, so the client knows that the stream is open (not awaited: nobody reads the stream before it is returned)
    stream.pushComment('open').catch(() => close())
    return stream
  })
}
