import { hostname } from 'node:os'
import type { Collection } from 'mongodb'
import type { MongocampContext } from '../context'
import type { HttpRequestFields } from '../events/bus'

/**
 * `mongocamp-plugin-requestlogging`: every request is a document of `<AUTH_PREFIX>request_logging` (`DatabaseRequestLoggingElement`),
 * written at the start with duration and response code -1 and completed at the end. Switched on with `REQUESTLOGGING_ENABLED`. The Scala
 * plugin wrote only on the coordinator of the cluster; here every instance writes the requests it answers.
 */

export interface RequestLogEntry {
  date: Date
  applicationName: string
  version: string
  containerName: string
  requestId: string
  httpMethod: string
  methodName: string
  uri: string
  remoteAddress: string
  userId: string
  duration: number
  responseCode: number
  controller: string
  controllerMethod: string
  comment: string
}

export function requestLogEntry(fields: HttpRequestFields, date: Date, application: { name: string, version: string }, containerName = hostname()): RequestLogEntry {
  return {
    date,
    applicationName: application.name,
    version: application.version,
    containerName,
    requestId: fields.requestId,
    httpMethod: fields.httpMethod,
    methodName: fields.methodName,
    uri: fields.uri,
    remoteAddress: fields.remoteAddress,
    userId: fields.userId,
    duration: -1,
    responseCode: -1,
    controller: fields.controller,
    controllerMethod: fields.controllerMethod,
    comment: fields.comment,
    ...(fields.traceId !== undefined ? { traceId: fields.traceId } : {}),
  }
}

/** Starts the request logging; the answer stops it and waits for the writes that are still running. */
export async function enableRequestLogging(context: MongocampContext): Promise<() => Promise<void>> {
  const { database, events, version, logger } = context
  const collection: Collection = database.db().collection(database.internalCollectionName('request_logging'))
  await collection.createIndex({ requestId: 1 })
  // the end of a request waits for the insert of its start
  const inserts = new Map<string, Promise<unknown>>()
  // the writes still running, so that close does not end the client below them
  const running = new Set<Promise<unknown>>()
  const track = <T>(write: Promise<T>): Promise<T> => {
    running.add(write)
    write.finally(() => running.delete(write)).catch(() => undefined)
    return write
  }
  const removeStart = events.on('http:requestStart', (event) => {
    const insert = track(collection.insertOne(requestLogEntry(event, event.eventDate, version)).catch(error => logger.error('could not log the request', error)))
    inserts.set(event.requestId, insert)
  })
  const removeCompleted = events.on('http:requestCompleted', async (event) => {
    const insert = inserts.get(event.requestId)
    inserts.delete(event.requestId)
    await track((async () => {
      await insert
      await collection.updateOne({ requestId: event.requestId }, { $set: { duration: Math.round(event.durationMillis), responseCode: event.responseCode } })
    })())
  })
  return async () => {
    removeStart()
    removeCompleted()
    await Promise.allSettled([...running])
  }
}
