import { ConfigKeys, metrics, requestLogging } from '@sfxcode/mongocamp-server-core'
import { definePlugin } from 'nitro'

/**
 * The features of the standalone server, switched on by its environment: `REQUESTLOGGING_ENABLED` and `METRICS_ENABLED` (also stored in
 * the database). An image built from this app adds further Nitro plugins on `mongocamp:ready` and `mongocamp:<event>` in the same way.
 */
export default definePlugin((nitroApp) => {
  nitroApp.hooks?.hook('mongocamp:ready', async (server) => {
    const { config } = server.context
    if (config.boolean(ConfigKeys.RequestLoggingEnabled)) {
      await server.use(requestLogging())
    }
    if (config.boolean(ConfigKeys.MetricsEnabled)) {
      await server.use(metrics())
    }
  })
})
