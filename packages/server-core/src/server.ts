import { H3 } from 'h3'
import { AuthService } from './auth/service'
import type { ConfigSources } from './config/store'
import { ConfigPersistence } from './config/persistence'
import { ConfigStore } from './config/store'
import type { MongocampContext, VersionInfo } from './context'
import type { DatabaseOptions } from './database'
import { MongocampDatabase } from './database'
import { newRequestId, preflightResponse, withCommonHeaders } from './http/cors'
import { toErrorResponse } from './http/errors'
import { registerAdminRoutes } from './routes/admin'
import { registerAggregationRoutes } from './routes/aggregation'
import { registerAuthRoutes } from './routes/auth'
import { registerBucketRoutes } from './routes/buckets'
import { registerCollectionRoutes } from './routes/collections'
import { registerDatabaseRoutes } from './routes/databases'
import { registerDocumentRoutes } from './routes/documents'
import { registerIndexRoutes } from './routes/indexes'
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
}

export interface MongocampServer {
  /** Web standard handler; paths start at the API root (`/version`, `/auth/login`, ...). */
  fetch: (request: Request) => Promise<Response>
  context: MongocampContext
  close: () => Promise<void>
}

const defaultVersion: VersionInfo = {
  name: 'mongocamp-server',
  version: '0.0.0',
  builtAt: new Date(),
}

const routeGroups: Array<[string, (app: H3, context: MongocampContext) => void]> = [
  ['InformationRoutes', registerInformationRoutes],
  ['AuthRoutes', registerAuthRoutes],
  ['AdminRoutes', registerAdminRoutes],
  ['ConfigurationRoutes', registerConfigurationRoutes],
  ['SystemRoutes', registerSystemRoutes],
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
  const configurations = new ConfigPersistence(database, config)
  const auth = new AuthService(database, config, version)
  try {
    // the stored configurations first: the secret of the tokens is one of them
    await configurations.initialize(options.configRefresh ?? undefined)
    await auth.initialize()
  }
  catch (error) {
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
    systemInfo: buildInfoCache(database.db()),
    shutdown: options.shutdown,
    routeGroups: routeGroups.map(([name]) => name),
  }
  const app = createApp(context)

  const fetch = async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') {
      return preflightResponse(request, config)
    }
    const requestId = newRequestId()
    let response: Response
    try {
      response = await app.fetch(request)
    }
    catch (error) {
      response = toErrorResponse(error)
    }
    return withCommonHeaders(response, request, config, context.version, requestId)
  }

  return {
    fetch,
    context,
    close: async () => {
      configurations.close()
      await database.close()
    },
  }
}
