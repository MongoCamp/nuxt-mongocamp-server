import { createMongocampServer } from '@sfxcode/mongocamp-server-core'
import type { MongocampServer } from '@sfxcode/mongocamp-server-core'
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

function mongocamp(): Promise<MongocampServer> {
  server ??= createMongocampServer({ version: { name: 'mongocamp-nitro-server', version: mainPackage.version }, shutdown }).catch((error) => {
    server = undefined
    throw error
  })
  return server
}

export default {
  port: Number.parseInt(process.env.SERVER_PORT ?? '', 10) || 8080,
  hostname: process.env.SERVER_INTERFACE || '0.0.0.0',
  async fetch(request: Request): Promise<Response> {
    return (await mongocamp()).fetch(request)
  },
}
