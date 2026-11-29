import { H3 } from 'h3'
import { dropScalaLeftovers } from './system/scala-leftovers'
import { AuthService } from './auth/service'
import type { ConfigSources } from './config/store'
import { ConfigKeys } from './config/definitions'
import { ConfigPersistence } from './config/persistence'
import { ConfigStore } from './config/store'
import type { MongocampContext, VersionInfo } from './context'
import type { DatabaseOptions } from './database'
import { MongocampDatabase } from './database'
import type { EventListener, EventName } from './events/bus'
import { EventBus } from './events/bus'
import { newRequestId, preflightResponse, withCommonHeaders } from './http/cors'
import { toErrorResponse } from './http/errors'
import { RequestEvents } from './http/request-events'
import type { JobHandler } from './jobs/scheduler'
import { CleanUpTokenJobClass, JobScheduler } from './jobs/scheduler'
import { registerAdminRoutes } from './routes/admin'
import { registerAggregationRoutes } from './routes/aggregation'
import { registerAuthRoutes } from './routes/auth'
import { registerBucketRoutes } from './routes/buckets'
import { registerCollectionRoutes } from './routes/collections'
import { registerDatabaseRoutes } from './routes/databases'
import { registerDocsRoutes } from './routes/docs'
import { registerDocumentRoutes } from './routes/documents'
import { registerIndexRoutes } from './routes/indexes'
import { registerJobRoutes } from './routes/jobs'
import { registerMonitoringRoutes } from './routes/monitoring'
import { MongocampMetrics } from './plugins/metrics'
import { enableRequestLogging } from './plugins/request-logging'
import { registerInformationRoutes } from './routes/information'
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
   * The jobs: `false` keeps the scheduler of this instance from running the jobs on their schedule (several instances of an application
   * need only one that runs them); `handlers` adds job handlers by class name; `refresh` is the interval to read the job changes of other
   * instances (default one minute, `false` for none).
   */
  /** Listeners of the events, registered before the start (`server:started`); later ones with `server.events.on(...)`. */
  on?: { [N in EventName]?: EventListener<N> }
  jobs?: boolean | { enabled?: boolean, handlers?: Record<string, JobHandler>, refresh?: number | false }
}

export interface MongocampServer {
  /** Web standard handler; paths start at the API root (`/version`, `/auth/login`, ...). */
  fetch: (request: Request) => Promise<Response>
  context: MongocampContext
  /** The registered routes as `METHOD /path/:param`, for checks against the OpenAPI spec. */
  routes: () => string[]
  /** The events of the server (`hookable`): `server.events.on('document:create', event => ...)`. */
  events: EventBus
  close: () => Promise<void>
}

const defaultVersion: VersionInfo = {
  name: 'mongocamp-nitro-server',
  version: '0.0.0',
  builtAt: new Date(),
}

const routeGroups: Array<[string, (app: H3, context: MongocampContext) => void]> = [
  ['InformationRoutes', registerInformationRoutes],
  ['AuthRoutes', registerAuthRoutes],
  ['AdminRoutes', registerAdminRoutes],
  ['ConfigurationRoutes', registerConfigurationRoutes],
  ['SystemRoutes', registerSystemRoutes],
  ['JobRoutes', registerJobRoutes],
  ['MetricsRoutes', registerMonitoringRoutes],
  ['ApiDocsRoutes', registerDocsRoutes],
  ['DatabaseRoutes', registerDatabaseRoutes],
  ['CollectionRoutes', registerCollectionRoutes],
  ['AggregationRoutes', registerAggregationRoutes],
  ['DocumentRoutes', registerDocumentRoutes],
  ['IndexRoutes', registerIndexRoutes],
  ['BucketRoutes', registerBucketRoutes],
]

function createApp(context: MongocampContext): H3 {
  const app = new H3({
    // errors are answered and logged (5xx) by toErrorResponse
    silent: true,
    onError: error => toErrorResponse(error),
  })
  for (const [, register] of routeGroups) {
    register(app, context)
  }
  return app
}

/** Creates and connects a MongoCamp server. */
export async function createMongocampServer(options: MongocampServerOptions = {}): Promise<MongocampServer> {
  const config = new ConfigStore({ env: options.env, values: options.config })
  const database = new MongocampDatabase(config, options)
  await database.connect()

  const version = { ...defaultVersion, ...options.version }
  const events = new EventBus()
  for (const [name, listener] of Object.entries(options.on ?? {})) {
    events.on(name as EventName, listener as EventListener<EventName>)
  }
  const configurations = new ConfigPersistence(database, config, events)
  const auth = new AuthService(database, config, version)
  const jobOptions = typeof options.jobs === 'object' ? options.jobs : { enabled: options.jobs ?? true }
  const handlers = new Map<string, JobHandler>([
    [CleanUpTokenJobClass, async () => {
      await auth.tokens.cleanUp()
    }],
    ...Object.entries(jobOptions.handlers ?? {}),
  ])
  const jobs = new JobScheduler(database, events, handlers, { enabled: jobOptions.enabled ?? true, refresh: jobOptions.refresh ?? 60_000 })
  try {
    // the stored configurations first: the secret of the tokens is one of them
    await configurations.initialize(options.configRefresh ?? undefined)
    if (config.boolean(ConfigKeys.MigrationDropScalaLeftovers)) {
      const leftovers = await dropScalaLeftovers(database)
      console.info(`[mongocamp] Scala leftovers: dropped ${leftovers.droppedCollections.length} Quartz collections (${leftovers.droppedCollections.join(', ') || '-'}), `
        + `removed ${leftovers.removedTokenEntries} token entries, rewrote ${leftovers.rewrittenJobs} job expressions`)
    }
    await auth.initialize()
    await jobs.initialize()
  }
  catch (error) {
    jobs.close()
    configurations.close()
    await database.close()
    throw error
  }

  const context: MongocampContext = {
    config,
    database,
    version,
    auth,
    configurations,
    events,
    jobs,
    systemInfo: buildInfoCache(database.db()),
    shutdown: options.shutdown,
    routeGroups: routeGroups.map(([name]) => name),
  }
  const cleanups: Array<() => void | Promise<void>> = []
  try {
    if (config.boolean(ConfigKeys.RequestLoggingEnabled)) {
      cleanups.push(await enableRequestLogging(context))
    }
    if (config.boolean(ConfigKeys.MetricsEnabled)) {
      const metrics = new MongocampMetrics(context)
      context.metrics = metrics
      metrics.startPersistence()
      cleanups.push(() => metrics.close())
    }
  }
  catch (error) {
    await Promise.allSettled(cleanups.map(cleanup => cleanup()))
    jobs.close()
    configurations.close()
    await database.close()
    throw error
  }
  const routeGroupNames = routeGroups.filter(([name]) => name !== 'MetricsRoutes' || context.metrics).map(([name]) => name)
  context.routeGroups = routeGroupNames
  const app = createApp(context)
  const requestEvents = new RequestEvents(events, auth)

  const fetch = async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') {
      return preflightResponse(request, config)
    }
    const requestId = newRequestId()
    const start = await requestEvents.started(request, requestId)
    let response: Response
    try {
      response = await app.fetch(request)
    }
    catch (error) {
      response = toErrorResponse(error)
    }
    requestEvents.completed(start, response)
    return withCommonHeaders(response, request, config, context.version, requestId)
  }

  events.publish('server:started', {})

  return {
    fetch,
    context,
    events,
    routes: () => app['~routes'].filter(route => route.route && route.method).map(route => `${route.method} ${route.route}`),
    close: async () => {
      // the plugins finish their writes before the database client is closed
      await Promise.allSettled(cleanups.map(cleanup => cleanup()))
      jobs.close()
      configurations.close()
      await database.close()
    },
  }
}
