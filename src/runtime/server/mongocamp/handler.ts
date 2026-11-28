import { defineHandler } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'
import type { EmbeddedServerConfig } from './core'
import { toCoreRequest, useMongocampCore } from './core'

/** The MongoCamp API under `server.prefix`: every request is answered by the embedded core (h3 2, like Nitro 3). */
export default defineHandler(async (event) => {
  const settings = useRuntimeConfig().mongocampServer as EmbeddedServerConfig
  const core = await useMongocampCore(settings)
  return core.fetch(toCoreRequest(event.req, settings.prefix))
})
