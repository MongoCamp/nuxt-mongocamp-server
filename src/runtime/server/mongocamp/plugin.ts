import { collections, metrics, requestLogging } from '@sfxcode/mongocamp-server-core'
import { declarations } from '#mongocamp/collections'
import { definePlugin } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'
import type { EmbeddedServerConfig } from './core'
import { closeMongocampCore } from './core'

/**
 * The Nitro plugin of the embedded server: switches on the features of the module options (`server.requestLogging`, `server.metrics`) and
 * the declared collections of `server/mongocamp/` when the server is ready, and closes it with Nitro. An application adds its own features and listeners the same way, in its own Nitro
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
    if (declarations.length > 0) {
      for (const { key, source, definition } of declarations) {
        // the type map of the client is keyed by the file name
        if (definition.name !== key) {
          server.context.logger.warn(`[mongocamp] ${source} declares the collection ${definition.name}: the types of the client know it as ${key}, name the file ${definition.name}.ts`)
        }
      }
      await server.use(collections(declarations.map(({ source, definition }) => ({ ...definition, source }))))
    }
  })
  nitroApp.hooks?.hook('close', async () => {
    await closeMongocampCore()
  })
})
