/** The option `server` of the module: the MongoCamp server embedded in the Nitro of the application. */
export interface ServerOptions {
  /** Serves the MongoCamp API from this application (default false: an external server at `url`). */
  enabled?: boolean
  /** The path of the API (default `/api/mongocamp-server`). */
  prefix?: string
  /** A MongoDB connection string; without it the `CONNECTION_*` configurations (env) are used. Better set by env (`NUXT_MONGOCAMP_SERVER_CONNECTION_URI`). */
  connectionUri?: string
  /** Configuration values by key (`CONNECTION_DATABASE`, `AUTH_SECRET`, ...); the env variables of the Scala server win. */
  config?: Record<string, unknown>
  /** Runs the jobs (token cleanup, ...) on their schedule in this instance (default true). */
  jobs?: boolean
  /** Writes every request as a document of `<AUTH_PREFIX>request_logging` (default false). */
  requestLogging?: boolean
  /** Serves `/system/monitoring/*` and writes the metric snapshots of `LOGGING_METRICS_MONGODB_*` (default false). */
  metrics?: boolean
  /**
   * The directory of the declared collections in the server directory of the application and its layers (default `mongocamp`, i.e.
   * `server/mongocamp/*.ts`). Registered in the embedded server and typed for the client; with an external server only typed, and only
   * when this option is set.
   */
  collectionsDir?: string
}

export interface ResolvedServerOptions {
  enabled: boolean
  prefix: string
  connectionUri: string
  config: Record<string, unknown>
  jobs: boolean
  requestLogging: boolean
  metrics: boolean
  collectionsDir: string
}

export const DefaultServerPrefix = '/api/mongocamp-server'
export const DefaultCollectionsDir = 'mongocamp'

/** A path with a leading and without a trailing slash; the root is not allowed (it would catch every route of the application). */
export function normalizePrefix(prefix: string | undefined): string {
  const trimmed = (prefix ?? DefaultServerPrefix).trim().replace(/\/+$/, '')
  const path = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  if (path === '/' || path === '') {
    throw new Error('[mongocamp] "server.prefix" must not be the root path')
  }
  return path
}

export function resolveServerOptions(options: ServerOptions | undefined): ResolvedServerOptions {
  return {
    enabled: options?.enabled ?? false,
    prefix: normalizePrefix(options?.prefix),
    connectionUri: options?.connectionUri ?? '',
    config: options?.config ?? {},
    jobs: options?.jobs ?? true,
    requestLogging: options?.requestLogging ?? false,
    metrics: options?.metrics ?? false,
    collectionsDir: options?.collectionsDir?.trim().replace(/^\/+|\/+$/g, '') || DefaultCollectionsDir,
  }
}

/** The url of the clients: the given one, else the prefix of the embedded server. */
export function resolveClientUrl(url: string | undefined, server: ResolvedServerOptions): string | undefined {
  if (url && url.length > 0) {
    return url
  }
  return server.enabled ? server.prefix : undefined
}
