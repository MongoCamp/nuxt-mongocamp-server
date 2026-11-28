import { H3 } from 'h3'
import { AuthService } from './auth/service'
import type { ConfigSources } from './config/store'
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

export interface MongocampServerOptions extends DatabaseOptions {
  /** Environment variables, `process.env` when omitted. */
  env?: ConfigSources['env']
  /** Configuration values by key (`CONNECTION_DATABASE`, `AUTH_SECRET`, ...). Env variables override them. */
  config?: ConfigSources['values']
  /** Name, version and build date reported by `/version`. */
  version?: Partial<VersionInfo>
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

function createApp(context: MongocampContext): H3 {
  const app = new H3({
    // errors are answered and logged (5xx) by toErrorResponse
    silent: true,
    onError: error => toErrorResponse(error),
  })
  registerInformationRoutes(app, context)
  registerAuthRoutes(app, context)
  registerAdminRoutes(app, context)
  registerDatabaseRoutes(app, context)
  registerCollectionRoutes(app, context)
  registerAggregationRoutes(app, context)
  registerDocumentRoutes(app, context)
  registerIndexRoutes(app, context)
  registerBucketRoutes(app, context)
  return app
}

/** Creates and connects a MongoCamp server. */
export async function createMongocampServer(options: MongocampServerOptions = {}): Promise<MongocampServer> {
  const config = new ConfigStore({ env: options.env, values: options.config })
  const database = new MongocampDatabase(config, options)
  await database.connect()

  const version = { ...defaultVersion, ...options.version }
  const auth = new AuthService(database, config, version)
  try {
    await auth.initialize()
  }
  catch (error) {
    await database.close()
    throw error
  }

  const context: MongocampContext = { config, database, version, auth }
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
    close: () => database.close(),
  }
}
