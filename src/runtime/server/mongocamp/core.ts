import type { MongocampServer } from '@sfxcode/mongocamp-server-core'
import { connectHooks, createMongocampServer } from '@sfxcode/mongocamp-server-core'
import { useNitroApp } from 'nitro/app'
import { useRuntimeConfig } from 'nitro/runtime-config'

/** The settings of the embedded server in the private runtime config (`runtimeConfig.mongocampServer`). */
export interface EmbeddedServerConfig {
  enabled: boolean
  prefix: string
  connectionUri: string
  config: Record<string, unknown>
  jobs: boolean
  requestLogging?: boolean
  metrics?: boolean
  version: { name: string, version: string }
}

let server: Promise<MongocampServer> | undefined

/**
 * The MongoCamp server of this Nitro instance, created with the first request. The env variables of the Scala server (`CONNECTION_*`,
 * `AUTH_*`, ...) are read by the core and win over `config`.
 */
export function useMongocampCore(settings: EmbeddedServerConfig | undefined = useRuntimeConfig().mongocampServer as EmbeddedServerConfig | undefined): Promise<MongocampServer> {
  if (!settings?.enabled) {
    return Promise.reject(new Error('[mongocamp] the embedded server is not enabled (module option "server.enabled")'))
  }
  server ??= createMongocampServer({
    connectionUri: settings.connectionUri || undefined,
    config: settings.config,
    jobs: settings.jobs,
    version: settings.version,
  }).then(async (created) => {
    // the events as Nitro hooks (`mongocamp:document:update`, ...) and `mongocamp:ready` for the Nitro plugins of the application
    const hooks = useNitroApp().hooks
    if (hooks) {
      await connectHooks(created, hooks)
    }
    return created
  }).catch((error) => {
    server = undefined
    throw error
  })
  return server
}

/** Closes the server (database, scheduler, timers) when Nitro stops. */
export async function closeMongocampCore(): Promise<void> {
  const current = server
  server = undefined
  if (current) {
    await (await current.catch(() => undefined))?.close()
  }
}

/** A request for the core: the path without the prefix, the body as a stream. */
export function toCoreRequest(request: Request, prefix: string): Request {
  const url = new URL(request.url)
  url.pathname = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) || '/' : url.pathname
  const headers = new Headers(request.headers)
  // the path the API is served at, for the server entry of the served spec (/docs/docs.yaml)
  headers.set('x-forwarded-prefix', prefix)
  const coreRequest = new Request(url, { method: request.method, headers, body: request.body, duplex: 'half', signal: request.signal } as RequestInit)
  // 2.11.0: the address of the connection (srvx) for the rate limits; a new Request has none
  const ip = (request as Request & { ip?: string }).ip
  if (ip !== undefined) {
    Object.defineProperty(coreRequest, 'ip', { value: ip, enumerable: false })
  }
  return coreRequest
}
