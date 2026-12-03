import { createHash } from 'node:crypto'
import type { CommandFailedEvent, CommandStartedEvent, CommandSucceededEvent } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext, Telemetry } from '../context'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { findOperation } from '../http/operations'
import type { MongocampFeature } from './index'

/**
 * OpenTelemetry tracing (2.11.0, opt-in): `server.use(tracing())`, or `OTEL_ENABLED=true` for the standalone server. A span per request
 * (incoming `traceparent` honoured) with the route, the operation, the collection or bucket, the user id (hashed unless
 * `OTEL_HASH_USER_ID=false`) and the status; child spans per MongoDB command (driver command monitoring), spans of job runs and
 * migrations. The request logs get the `traceId`.
 *
 * Only `@opentelemetry/api` is used (an optional dependency, imported when the feature starts — absent: a clear error); the SDK, the
 * exporter and the context manager are the host's (`@opentelemetry/sdk-node`, or the default of the standalone server). Without an SDK
 * every span is a no-op. MongoDB command spans need command monitoring from the start: `OTEL_ENABLED=true` sets it when the client is
 * created; a feature switched on later only sees the commands of new connections.
 */

type OtelApi = typeof import('@opentelemetry/api')

export interface TracingOptions {
  /** The name of the tracer, default `mongocamp`. */
  tracerName?: string
  /** Hash the user id (sha256, 16 hex digits); default `OTEL_HASH_USER_ID` (true). */
  hashUserId?: boolean
}

/** Commands of the driver that are no work of a request. */
const ignoredCommands = new Set(['hello', 'isMaster', 'ismaster', 'ping', 'saslStart', 'saslContinue', 'killCursors', 'endSessions', 'buildInfo'])

async function loadApi(): Promise<OtelApi> {
  try {
    return await import('@opentelemetry/api' as string) as OtelApi
  }
  catch {
    throw new MongocampError('tracing needs the optional dependency @opentelemetry/api (npm install @opentelemetry/api) and an OpenTelemetry SDK', 501, ErrorCodes.dependencyMissing)
  }
}

/** The collection or bucket of a path of the API. */
function targetOf(path: string): { collection?: string, bucket?: string } {
  const collection = /^\/mongodb\/collections\/([^/]+)/.exec(path)?.[1]
  if (collection !== undefined) {
    return { collection: decodeURIComponent(collection) }
  }
  const bucket = /^\/mongodb\/buckets\/([^/]+)/.exec(path)?.[1]
  return bucket !== undefined ? { bucket: decodeURIComponent(bucket) } : {}
}

export function hashedUserId(userId: string): string {
  return createHash('sha256').update(userId).digest('hex').slice(0, 16)
}

/** Creates the telemetry of the context (used by the server's fetch, the migrations and the jobs). */
export async function createTelemetry(context: MongocampContext, options: TracingOptions = {}): Promise<{ telemetry: Telemetry, stop: () => void }> {
  const api = await loadApi()
  const tracer = api.trace.getTracer(options.tracerName ?? 'mongocamp')
  const hashUser = options.hashUserId ?? context.config.boolean(ConfigKeys.OtelHashUserId)
  const getter = { keys: (carrier: Headers) => [...carrier.keys()], get: (carrier: Headers, key: string) => carrier.get(key) ?? undefined }

  const telemetry: Telemetry = {
    request: async (request, run) => {
      const url = new URL(request.url)
      const operation = findOperation(request.method, url.pathname)
      const parent = api.propagation.extract(api.ROOT_CONTEXT, request.headers, getter)
      const target = targetOf(url.pathname)
      return tracer.startActiveSpan(`${request.method} ${operation?.operationId ?? url.pathname}`, {
        kind: api.SpanKind.SERVER,
        attributes: {
          'http.request.method': request.method,
          'url.path': url.pathname,
          ...(operation !== undefined ? { 'mongocamp.operation': operation.operationId } : {}),
          ...(target.collection !== undefined ? { 'mongocamp.collection': target.collection } : {}),
          ...(target.bucket !== undefined ? { 'mongocamp.bucket': target.bucket } : {}),
        },
      }, parent, async (span) => {
        const traceId = span.spanContext().traceId
        try {
          const response = await run(traceId)
          span.setAttribute('http.response.status_code', response.status)
          const userId = context.auth.userOf(request)
          if (userId !== undefined && userId !== '') {
            span.setAttribute('enduser.id', hashUser ? hashedUserId(userId) : userId)
          }
          if (response.status >= 500) {
            span.setStatus({ code: api.SpanStatusCode.ERROR })
          }
          return response
        }
        catch (error) {
          span.recordException(error as Error)
          span.setStatus({ code: api.SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) })
          throw error
        }
        finally {
          span.end()
        }
      })
    },
    span: (name, attributes, run) => tracer.startActiveSpan(name, { attributes }, async (span) => {
      try {
        return await run()
      }
      catch (error) {
        span.recordException(error as Error)
        span.setStatus({ code: api.SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) })
        throw error
      }
      finally {
        span.end()
      }
    }),
  }

  // MongoDB commands as child spans of the active span (the request, a job, a migration)
  const client = context.database.client
  client.options.monitorCommands = true
  const commands = new Map<number, ReturnType<typeof tracer.startSpan>>()
  const started = (event: CommandStartedEvent) => {
    if (ignoredCommands.has(event.commandName)) {
      return
    }
    const collection = event.command[event.commandName]
    commands.set(event.requestId, tracer.startSpan(`${event.commandName} ${event.databaseName}${typeof collection === 'string' ? `.${collection}` : ''}`, {
      kind: api.SpanKind.CLIENT,
      attributes: {
        'db.system.name': 'mongodb',
        'db.namespace': event.databaseName,
        'db.operation.name': event.commandName,
        ...(typeof collection === 'string' ? { 'db.collection.name': collection } : {}),
      },
    }, api.context.active()))
  }
  const finished = (event: CommandSucceededEvent | CommandFailedEvent) => {
    const span = commands.get(event.requestId)
    if (span === undefined) {
      return
    }
    commands.delete(event.requestId)
    if ('failure' in event) {
      span.recordException(event.failure)
      span.setStatus({ code: api.SpanStatusCode.ERROR, message: event.failure.message })
    }
    span.end()
  }
  client.on('commandStarted', started)
  client.on('commandSucceeded', finished)
  client.on('commandFailed', finished)

  // job runs as spans (after the run: the scheduler has no context of its own)
  const stopJobs = context.events.on('job:executed', (event) => {
    const end = Date.now()
    const span = tracer.startSpan(`job ${event.jobGroup}.${event.jobName}`, { startTime: end - event.durationMillis, attributes: { 'mongocamp.job.class': event.className } }, api.ROOT_CONTEXT)
    if (event.error !== undefined) {
      span.setStatus({ code: api.SpanStatusCode.ERROR, message: event.error instanceof Error ? event.error.message : String(event.error) })
    }
    span.end(end)
  })

  return {
    telemetry,
    stop: () => {
      client.off('commandStarted', started)
      client.off('commandSucceeded', finished)
      client.off('commandFailed', finished)
      for (const span of commands.values()) {
        span.end()
      }
      commands.clear()
      stopJobs()
    },
  }
}

/** The tracing feature (see above). */
export function tracing(options: TracingOptions = {}): MongocampFeature {
  return {
    name: 'tracing',
    setup: async (context) => {
      const { telemetry, stop } = await createTelemetry(context, options)
      context.telemetry = telemetry
      return () => {
        stop()
        if (context.telemetry === telemetry) {
          context.telemetry = undefined
        }
      }
    },
  }
}
