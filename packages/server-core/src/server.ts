import { H3 } from 'h3'
import type { ConfigSources } from './config/store'
import { ConfigStore } from './config/store'
import type { MongocampContext, VersionInfo } from './context'
import type { DatabaseOptions } from './database'
import { MongocampDatabase } from './database'
import { newRequestId, preflightResponse, withCommonHeaders } from './http/cors'
import { toErrorResponse } from './http/errors'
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
    onError: error => toErrorResponse(error),
  })
  registerInformationRoutes(app, context)
  return app
}

/** Creates and connects a MongoCamp server. */
export async function createMongocampServer(options: MongocampServerOptions = {}): Promise<MongocampServer> {
  const config = new ConfigStore({ env: options.env, values: options.config })
  const database = new MongocampDatabase(config, options)
  await database.connect()

  const context: MongocampContext = {
    config,
    database,
    version: { ...defaultVersion, ...options.version },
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
    close: () => database.close(),
  }
}
