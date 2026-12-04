import type { TransactionOptions } from 'mongodb'
import { H3 } from 'h3'
import { parseDuration } from './config/duration'
import type { EnqueueOptions, QueuedJob } from './jobs/queue'
import { JobQueue } from './jobs/queue'
import { Outbox } from './events/outbox'
import { Webhooks } from './events/webhooks'
import { AuthFlows } from './auth/flows/flows'
import { listRoutes } from './http/routes'
import { dropScalaLeftovers } from './system/scala-leftovers'
import { AuthService, readCredentials } from './auth/service'
import { RateLimiter } from './http/rate-limit'
import type { ConfigSources } from './config/store'
import { ConfigKeys } from './config/definitions'
import { ConfigPersistence } from './config/persistence'
import { ConfigStore } from './config/store'
import type { MongocampContext, VersionInfo } from './context'
import type { DatabaseOptions } from './database'
import { MongocampDatabase } from './database'
import type { EventListener, EventName } from './events/bus'
import { EventBus } from './events/bus'
import type { InterceptorName, WriteInterceptor } from './events/interceptors'
import { WriteInterceptors } from './events/interceptors'
import { CollectionRegistry } from './collections/declarations'
import { BucketRegistry } from './gridfs/declarations'
import { DocumentService } from './documents/service'
import type { ServerCollection, ServerCollectionOptions } from './documents/server-collection'
import { createServerCollection } from './documents/server-collection'
import type { MongocampTransaction } from './documents/transaction'
import { runTransaction } from './documents/transaction'
import { compressResponse } from './http/compression'
import { newRequestId, preflightResponse, withCommonHeaders } from './http/cors'
import type { ErrorResponseOptions } from './http/errors'
import { toErrorResponse } from './http/errors'
import type { ExtendedJsonMode } from './bson/response'
import { DefaultExtendedJsonMode, documentToJson, parseExtendedJsonMode } from './bson/response'
import { addRequestFields } from './http/request-fields'
import { RequestEvents } from './http/request-events'
import type { JobHandler } from './jobs/scheduler'
import { CleanUpTokenJobClass, JobScheduler } from './jobs/scheduler'
import { BackupJobClass, runBackup } from './jobs/backup'
import { registerBackupRoutes } from './routes/backups'
import { registerQueueRoutes } from './routes/queue'
import { registerWebhookRoutes } from './routes/webhooks'
import { registerMcpRoutes } from './routes/mcp'
import type { MongocampLogger, RequestLog } from './logger'
import { consoleLogger } from './logger'
import { registerAdminRoutes } from './routes/admin'
import { registerAggregationRoutes } from './routes/aggregation'
import { registerAuthRoutes } from './routes/auth'
import { registerBucketRoutes } from './routes/buckets'
import { registerCollectionRoutes } from './routes/collections'
import { registerDatabaseRoutes } from './routes/databases'
import { registerDocsRoutes } from './routes/docs'
import { registerDocumentRoutes } from './routes/documents'
import { registerBatchRoutes } from './routes/batch'
import { registerViewRoutes } from './routes/views'
import { registerIndexRoutes } from './routes/indexes'
import { registerJobRoutes } from './routes/jobs'
import { registerMigrationRoutes } from './routes/migrations'
import { registerMonitoringRoutes } from './routes/monitoring'
import type { MongocampFeature } from './features'
import { metrics, requestLogging } from './features'
import { registerInformationRoutes } from './routes/information'
import { registerHealthRoutes } from './routes/health'
import { closeWatches, registerWatchRoutes } from './routes/watch'
import { registerConfigurationRoutes, registerSystemRoutes } from './routes/system'
import { buildInfoCache } from './system/info'

export interface MongocampServerOptions extends DatabaseOptions {
  /** Environment variables, `process.env` when omitted. */
  env?: ConfigSources['env']
  /** Configuration values by key (`CONNECTION_DATABASE`, `AUTH_SECRET`, ...). Env variables override them. */
  config?: ConfigSources['values']
  /** Name, version and build date reported by `/version`. */
  version?: Partial<VersionInfo>
  /**
   * Stops the process for `DELETE /system` (the standalone server). Without it the route answers 400: an embedding application decides
   * itself when it stops.
   */
  shutdown?: (force: boolean) => void | Promise<void>
  /** Interval in milliseconds to read configuration changes of other instances, `false` for none. Default one minute. */
  configRefresh?: number | false
  /**
   * Deprecated (removed in 3.0): switches request logging and metrics on from `REQUESTLOGGING_ENABLED` / `METRICS_ENABLED` (default true).
   * A host that adds them itself with `server.use(requestLogging())` / `server.use(metrics())` passes false.
   */
  featureSwitches?: boolean
  /** The log of the server (start, failed jobs and writes, 5xx errors); `console` when omitted. */
  logger?: MongocampLogger
  /** Listeners of the events, registered before the start (`server:started`); later ones with `server.events.on(...)`. */
  on?: { [N in EventName]?: EventListener<N> }
  /** Before-hooks of the document writes, registered before the start; later ones with `server.interceptors.on(...)`. */
  intercept?: { [N in InterceptorName]?: WriteInterceptor<N> }
  /**
   * The jobs: `false` keeps the scheduler of this instance from running the jobs on their schedule (several instances of an application
   * need only one that runs them; the configuration `JOBS_ENABLED=false` does the same); `handlers` adds job handlers by class name (later
   * ones with `server.registerJobHandler(...)`); `refresh` is the interval to read the job changes of other instances (default one minute,
   * `false` for none).
   */
  jobs?: boolean | { enabled?: boolean, handlers?: Record<string, JobHandler>, refresh?: number | false }
}

/** Options of one request. */
export interface FetchOptions {
  /**
   * The wide event of the request in the host (e.g. `useLogger(event)` of evlog): the server adds its fields under `mongocamp` (operation,
   * user, collection or bucket, rows, error code), the host emits it.
   */
  log?: RequestLog
  /** The id of the request in the host (e.g. the one of its wide event), used for `x-request-id` and the events; a new one without. */
  requestId?: string
}

export interface MongocampServer {
  /** Web standard handler; paths start at the API root (`/version`, `/auth/login`, ...). */
  fetch: (request: Request, options?: FetchOptions) => Promise<Response>
  context: MongocampContext
  /** The registered routes as `METHOD /path/:param`, for checks against the OpenAPI spec. */
  routes: () => string[]
  /** The events of the server (`hookable`): `server.events.on('document:create', event => ...)`. */
  events: EventBus
  /**
   * The before-hooks of the document writes, awaited and able to change or refuse a write:
   * `server.interceptors.on('document:beforeInsert', ({ documents }) => ...)`.
   */
  interceptors: WriteInterceptors
  /**
   * Adds a job handler after the start: the stored jobs with this `className` are scheduled right away. Returns a function that removes the
   * handler again. A Nuxt application registers its handlers this way in a Nitro plugin (`(await useMongocampCore()).registerJobHandler(...)`).
   */
  registerJobHandler: (className: string, handler: JobHandler) => () => void
  /** The job queue (3.0.0): `server.queue.handle('sendMail', async ({ payload }) => ...)`, list, retry, delete. */
  queue: JobQueue
  /** Adds a one-off job (3.0.0): `server.enqueue('sendMail', payload, { delay: '5m', retries: 5, key })`. */
  enqueue: (name: string, payload?: unknown, options?: EnqueueOptions) => Promise<QueuedJob>
  /**
   * Switches an optional part on (`requestLogging()`, `metrics()`), typically from a Nitro plugin on `mongocamp:ready`. A feature with the
   * same name is used once; it is stopped by `close`.
   */
  use: (feature: MongocampFeature) => Promise<void>
  /**
   * The documents of a collection for a user in server code (2.4.0): the same grants, scope, validation, behaviours and events as the API.
   * `user`: an id, an authorized user, a request (its credentials) or `'system'`.
   */
  collection: <T = Record<string, unknown>, I = T, Refs = Record<string, string>, Collections = Record<never, never>>(name: string, options: ServerCollectionOptions) => ServerCollection<T, I, Refs, Collections>
  /**
   * Several writes of server collections in one transaction (2.10.0), all or nothing; events after the commit. Needs a replica set
   * (501 otherwise). `tx.collection(name, { user })` as `collection`.
   */
  transaction: <R>(body: (transaction: MongocampTransaction) => Promise<R>, options?: TransactionOptions) => Promise<R>
  close: () => Promise<void>
}

const defaultVersion: VersionInfo = {
  name: 'mongocamp-nitro-server',
  version: '0.0.0',
  builtAt: new Date(),
}

const routeGroups: Array<(app: H3, context: MongocampContext) => void> = [
  registerInformationRoutes,
  registerHealthRoutes,
  registerAuthRoutes,
  registerAdminRoutes,
  registerConfigurationRoutes,
  registerSystemRoutes,
  registerJobRoutes,
  registerMigrationRoutes,
  registerBackupRoutes,
  registerQueueRoutes,
  registerWebhookRoutes,
  registerMcpRoutes,
  registerMonitoringRoutes,
  registerDocsRoutes,
  registerDatabaseRoutes,
  registerCollectionRoutes,
  registerAggregationRoutes,
  // before the documents: `…/documents/watch` is no document id
  registerWatchRoutes,
  registerDocumentRoutes,
  registerBatchRoutes,
  registerViewRoutes,
  registerIndexRoutes,
  registerBucketRoutes,
]

/** The options of an error answer: `ERRORS_EXPOSE_INTERNAL`, and the Extended JSON mode of the request for a version conflict (2.6.0). */
function errorOptions(config: ConfigStore, url: URL): ErrorResponseOptions {
  let mode: ExtendedJsonMode = DefaultExtendedJsonMode
  try {
    mode = parseExtendedJsonMode(url.searchParams.get('extendedJson')) ?? DefaultExtendedJsonMode
  }
  catch {
    // an invalid mode was refused by the route already; the error answer keeps relaxed
  }
  return { exposeInternal: config.boolean(ConfigKeys.ErrorsExposeInternal), currentIn: document => documentToJson(document, mode) }
}

function createApp(context: MongocampContext): H3 {
  const app = new H3({
    // errors are answered and logged (5xx) by toErrorResponse
    silent: true,
    onError: (error, event) => toErrorResponse(error, errorLogger(context.logger), errorOptions(context.config, event.url)),
  })
  // the limits of every request (2.5.0); read once per request, a stored configuration change applies to the next request
  app.use((event) => {
    event.context.mongocampBodyMaxBytes = context.config.number(ConfigKeys.BodyMaxBytes)
  })
  for (const register of routeGroups) {
    register(app, context)
  }
  return app
}

/** Logs the errors that are answered with a 5xx status. */
function errorLogger(logger: MongocampLogger) {
  return (error: unknown, status: number) => {
    if (status >= 500) {
      logger.error('[mongocamp]', error)
    }
  }
}

/** Creates and connects a MongoCamp server. */
export async function createMongocampServer(options: MongocampServerOptions = {}): Promise<MongocampServer> {
  const config = new ConfigStore({ env: options.env, values: options.config })
  const database = new MongocampDatabase(config, options)
  await database.connect()

  const version = { ...defaultVersion, ...options.version }
  const logger = options.logger ?? consoleLogger
  const events = new EventBus((message, error) => logger.error(message, error))
  for (const [name, listener] of Object.entries(options.on ?? {})) {
    events.on(name as EventName, listener as EventListener<EventName>)
  }
  const interceptors = new WriteInterceptors()
  for (const [name, interceptor] of Object.entries(options.intercept ?? {})) {
    interceptors.on(name as InterceptorName, interceptor as WriteInterceptor<InterceptorName>)
  }
  const configurations = new ConfigPersistence(database, config, events, logger)
  const auth = new AuthService(database, config, version)
  // 2.11.0: the rate limits (RATE_LIMIT_*), off until configured
  const limiter = new RateLimiter(config, database)
  auth.limiter = limiter
  limiter.warn = message => logger.warn(message)
  const jobOptions = typeof options.jobs === 'object' ? options.jobs : { enabled: options.jobs ?? true }
  const handlers = new Map<string, JobHandler>([
    [CleanUpTokenJobClass, async () => {
      await auth.tokens.cleanUp()
    }],
    // 2.11.0: backups by a job of the application (className mongocamp.BackupJob, a cron of its choice)
    [BackupJobClass, async () => {
      await runBackup(context)
    }],
    ...Object.entries(jobOptions.handlers ?? {}),
  ])
  // 3.0.0: the job queue; its worker starts with the first handler
  const queue = new JobQueue(database, config, events, logger, parseDuration)
  const jobs = new JobScheduler(database, events, handlers, { enabled: (jobOptions.enabled ?? true) && config.boolean(ConfigKeys.JobsEnabled), refresh: jobOptions.refresh ?? 60_000 }, logger)
  try {
    // the stored configurations first: the secret of the tokens is one of them
    await configurations.initialize(options.configRefresh ?? undefined)
    if (config.boolean(ConfigKeys.MigrationDropScalaLeftovers)) {
      const leftovers = await dropScalaLeftovers(database)
      logger.info(`[mongocamp] Scala leftovers: dropped ${leftovers.droppedCollections.length} Quartz collections (${leftovers.droppedCollections.join(', ') || '-'}), `
        + `removed ${leftovers.removedTokenEntries} token entries, rewrote ${leftovers.rewrittenJobs} job expressions, removed ${leftovers.removedSettings} plugin settings`)
    }
    await auth.initialize(logger)
    // 3.0.0 (plan 12 phase 24): registration, verification and password reset (opt-in, users of the database)
    const mongoHolder = auth.mongoHolder
    if (mongoHolder !== undefined) {
      const flows = new AuthFlows(auth, mongoHolder, config, events, logger)
      if (flows.registration !== 'off' || flows.passwordReset || flows.passwordless) {
        await flows.initialize()
        auth.flows = flows
      }
    }
    await jobs.initialize()
  }
  catch (error) {
    jobs.close()
    configurations.close()
    await database.close()
    throw error
  }

  let documents: DocumentService | undefined
  let webhookRegistry: Webhooks | undefined
  let outboxInstance: Outbox | undefined
  const context: MongocampContext = {
    config,
    logger,
    database,
    version,
    auth,
    configurations,
    events,
    interceptors,
    collections: new CollectionRegistry(),
    buckets: new BucketRegistry(),
    // created on first use: the service needs the context
    get documents() {
      return documents ??= new DocumentService(context)
    },
    jobs,
    queue,
    get outbox() {
      return outboxInstance ??= new Outbox(context)
    },
    // created on first use: it needs the context
    get webhooks() {
      return webhookRegistry ??= new Webhooks(context)
    },
    systemInfo: buildInfoCache(database.db()),
    shutdown: options.shutdown,
    lifecycle: { shuttingDown: false },
  }
  const cleanups: Array<() => void | Promise<void>> = []
  const used = new Set<string>()
  const use = async (feature: MongocampFeature): Promise<void> => {
    if (used.has(feature.name)) {
      return
    }
    used.add(feature.name)
    cleanups.push(await feature.setup(context))
  }
  try {
    if (options.featureSwitches !== false) {
      for (const [key, feature] of [[ConfigKeys.RequestLoggingEnabled, requestLogging()], [ConfigKeys.MetricsEnabled, metrics()]] as const) {
        if (config.boolean(key)) {
          logger.warn(`[mongocamp] ${key} is deprecated for embedding hosts (removed in 3.0): add the feature with server.use(${feature.name}()), e.g. in a Nitro plugin on mongocamp:ready`)
          await use(feature)
        }
      }
    }
  }
  catch (error) {
    await Promise.allSettled(cleanups.map(cleanup => cleanup()))
    jobs.close()
    configurations.close()
    await database.close()
    throw error
  }
  // 3.0.0: the stored webhooks and the listeners of the document events (they cost nothing for collections without a webhook)
  await context.webhooks.start()
  // 3.0.0: events of transactions that a crashed instance left (only with transactions: a replica set)
  if (await database.supportsTransactions()) {
    context.outbox.start()
  }
  const app = createApp(context)
  const requestEvents = new RequestEvents(events, auth)

  const fetch = async (request: Request, fetchOptions: FetchOptions = {}): Promise<Response> => {
    if (request.method === 'OPTIONS') {
      return preflightResponse(request, config)
    }
    const requestId = fetchOptions.requestId || newRequestId()
    const handle = async (traceId?: string): Promise<Response> => {
      const start = await requestEvents.started(request, requestId, traceId)
      let response: Response
      const credentials = readCredentials(request)
      try {
        await limiter.checkRequest(request, credentials)
        response = await app.fetch(request)
      }
      catch (error) {
        response = toErrorResponse(error, errorLogger(logger), errorOptions(config, new URL(request.url)))
      }
      await limiter.afterRequest(request, credentials, auth.userOf(request) !== undefined).catch(() => undefined)
      requestEvents.completed(start, response)
      if (fetchOptions.log) {
        addRequestFields(fetchOptions.log, request, response, start.fields, auth.userOf(request))
        if (traceId !== undefined) {
          fetchOptions.log.set({ traceId })
        }
      }
      return response
    }
    // 2.11.0: in a span of the tracing, when it is on
    const response = context.telemetry !== undefined ? await context.telemetry.request(request, handle) : await handle()
    const answered = withCommonHeaders(response, request, config, context.version, requestId)
    return config.boolean(ConfigKeys.ResponseCompression) ? compressResponse(request, answered) : answered
  }

  events.publish('server:started', {})

  return {
    fetch,
    context,
    events,
    interceptors,
    registerJobHandler: (className, handler) => jobs.registerHandler(className, handler),
    queue,
    enqueue: (name, payload, enqueueOptions) => queue.enqueue(name, payload, enqueueOptions),
    use,
    collection: (name, collectionOptions) => createServerCollection(context, name, collectionOptions),
    transaction: (body, transactionOptions) => runTransaction(context, body, transactionOptions),
    routes: () => listRoutes(app),
    close: async () => {
      // 2.11.0: the readiness answers 503 from now on
      context.lifecycle.shuttingDown = true
      // the live updates end first (2.5.0), then the features finish their writes before the database client is closed
      await closeWatches(context)
      await Promise.allSettled(cleanups.map(cleanup => cleanup()))
      context.webhooks.stop()
      await context.outbox.stop()
      await queue.close()
      jobs.close()
      configurations.close()
      await database.close()
    },
  }
}
