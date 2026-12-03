import { buckets as bucketsFeature, collections, metrics, migrations as migrationsFeature, requestLogging, seeds as seedsFeature } from '@sfxcode/mongocamp-server-core'
import { declarations } from '#mongocamp/collections'
import { migrations } from '#mongocamp/migrations'
import { seeds } from '#mongocamp/seeds'
import { buckets } from '#mongocamp/buckets'
import { definePlugin } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'
import type { EmbeddedServerConfig } from './core'
import { closeMongocampCore } from './core'

/**
 * The Nitro plugin of the embedded server: switches on the features of the module options (`server.requestLogging`, `server.metrics`) and
 * the declared collections, migrations and seeds of `server/mongocamp/` when the server is ready, and closes it with Nitro. An application adds its own features and listeners the same way, in its own Nitro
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
    // 2.11.0: the declared buckets of server/mongocamp/buckets, before the collections (their file references)
    if (buckets.length > 0) {
      await server.use(bucketsFeature(buckets.map(({ source, definition }) => ({ ...definition, source }))))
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
    // 2.11.0: after the declarations (validators and indexes synced), before the first request; a failed migration stops the start
    if (migrations.length > 0) {
      await server.use(migrationsFeature(migrations.map(({ id, source, definition }) => ({ ...definition, id: definition.id ?? id, source }))))
    }
    if (seeds.length > 0) {
      await server.use(seedsFeature(seeds.map(({ source, definition }) => ({ ...definition, source }))))
    }
  })
  nitroApp.hooks?.hook('close', async () => {
    await closeMongocampCore()
  })
})
