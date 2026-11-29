import type { MongocampContext } from '../context'
import { MongocampMetrics } from './metrics'
import { enableRequestLogging } from './request-logging'

/**
 * An optional part of the server that a host switches on with `server.use(...)`, typically from a Nitro plugin on the hook
 * `mongocamp:ready`. `setup` starts it and answers the function that stops it (called by `server.close()`).
 */
export interface MongocampFeature {
  name: string
  setup: (context: MongocampContext) => Promise<() => void | Promise<void>> | (() => void | Promise<void>)
}

/** Every request as a document of `<AUTH_PREFIX>request_logging`. */
export function requestLogging(): MongocampFeature {
  return { name: 'requestLogging', setup: context => enableRequestLogging(context) }
}

/** `/system/monitoring/{runtime,system,mongodb,events,prometheus}` and the snapshots of `LOGGING_METRICS_MONGODB_*`. */
export function metrics(): MongocampFeature {
  return {
    name: 'metrics',
    setup: (context) => {
      const created = new MongocampMetrics(context)
      context.metrics = created
      created.startPersistence()
      return () => {
        created.close()
        context.metrics = undefined
      }
    },
  }
}
