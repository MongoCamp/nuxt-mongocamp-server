import { metrics, requestLogging } from '@sfxcode/mongocamp-server-core'
import { definePlugin } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'
import type { EmbeddedServerConfig } from './core'
import { closeMongocampCore } from './core'

/**
 * The Nitro plugin of the embedded server: switches on the features of the module options (`server.requestLogging`, `server.metrics`)
 * when the server is ready, and closes it with Nitro. An application adds its own features and listeners the same way, in its own Nitro
 * plugin on the hooks `mongocamp:ready` and `mongocamp:<event>`.
 */
export default definePlugin((nitroApp) => {
  const settings = useRuntimeConfig().mongocampServer as EmbeddedServerConfig
  nitroApp.hooks?.hook('mongocamp:ready', async (server) => {
    if (settings.requestLogging) {
      await server.use(requestLogging())
    }
    if (settings.metrics) {
      await server.use(metrics())
    }
  })
  nitroApp.hooks?.hook('close', async () => {
    await closeMongocampCore()
  })
})
