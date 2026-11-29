import type { FetchOptions, RequestLog } from '@sfxcode/mongocamp-server-core'
import { defineHandler } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'
import type { EmbeddedServerConfig } from './core'
import { toCoreRequest, useMongocampCore } from './core'

type HostLog = RequestLog & { getContext?: () => { requestId?: unknown } }

/**
 * The wide event of the request when the application logs with evlog (`evlog/nuxt` puts it on `event.req.context.log`): the core adds its
 * fields and takes its request id. Without evlog nothing changes; the module never imports it.
 */
function fetchOptionsOf(request: Request): FetchOptions | undefined {
  const log = (request as Request & { context?: { log?: HostLog } }).context?.log
  if (!log || typeof log.set !== 'function') {
    return undefined
  }
  const requestId = log.getContext?.().requestId
  return { log, requestId: typeof requestId === 'string' ? requestId : undefined }
}

/** The MongoCamp API under `server.prefix`: every request is answered by the embedded core (h3 2, like Nitro 3). */
export default defineHandler(async (event) => {
  const settings = useRuntimeConfig().mongocampServer as EmbeddedServerConfig
  const core = await useMongocampCore(settings)
  return core.fetch(toCoreRequest(event.req, settings.prefix), fetchOptionsOf(event.req))
})
