import { connectHooks, createMongocampServer } from '@sfxcode/mongocamp-server-core'
import type { MongocampLogger, MongocampServer, RequestLog } from '@sfxcode/mongocamp-server-core'
import { log } from 'evlog'
import { useNitroApp } from 'nitro/app'
// the version of the main package (@sfxcode/nuxt-mongocamp-server), bundled at build time; the embedded server reports the same
import mainPackage from '../../package.json' with { type: 'json' }

/**
 * Standalone MongoCamp server: the whole API is served by the core, configured through the env variables of the Scala server
 * (`CONNECTION_*`, `AUTH_*`, ...). It listens on `SERVER_INTERFACE:SERVER_PORT` (default `0.0.0.0:8080`) like the Scala server;
 * Nitro's `NITRO_HOST`/`NITRO_PORT` (or `HOST`/`PORT`) win.
 */
let server: Promise<MongocampServer> | undefined

/** `DELETE /system`, SIGTERM and SIGINT: close the core (database, timers, running log writes), then exit. */
async function shutdown(): Promise<void> {
  try {
    await (await server)?.close()
  }
  finally {
    process.exit(0)
  }
}

// Node as PID 1 of a container (docker stop) ignores SIGTERM without a handler, and the Nitro runtime registers none here
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    shutdown().catch(() => process.exit(1))
  })
}

/** The log of the core on evlog (initialized by the evlog Nitro module): tagged lines, errors as structured fields. */
const logger: MongocampLogger = {
  info: message => log.info('mongocamp', message),
  warn: message => log.warn('mongocamp', message),
  error: (message, error) => log.error({
    action: 'mongocamp',
    message,
    ...(error === undefined ? {} : { error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error }),
  }),
}

function mongocamp(): Promise<MongocampServer> {
  // the features are switched on by the Nitro plugins (plugins/features.ts) on mongocamp:ready, not by the core
  server ??= createMongocampServer({ version: { name: 'mongocamp-nitro-server', version: mainPackage.version }, shutdown, logger, featureSwitches: false }).then(async (created) => {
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

export default {
  port: Number.parseInt(process.env.SERVER_PORT ?? '', 10) || 8080,
  hostname: process.env.SERVER_INTERFACE || '0.0.0.0',
  async fetch(request: Request): Promise<Response> {
    // the wide event of evlog for this request (event.req.context.log): the core adds operation, user, collection, rows and error code
    const requestLog = (request as Request & { context?: { log?: RequestLog & { getContext?: () => { requestId?: unknown } } } }).context?.log
    if (!requestLog) {
      return (await mongocamp()).fetch(request)
    }
    // one id for the wide event, the x-request-id header and the events of the core
    const requestId = requestLog.getContext?.().requestId
    return (await mongocamp()).fetch(request, { log: requestLog, requestId: typeof requestId === 'string' ? requestId : undefined })
  },
}
