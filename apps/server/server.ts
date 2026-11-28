import { createMongocampServer } from '@sfxcode/mongocamp-server-core'
import type { MongocampServer } from '@sfxcode/mongocamp-server-core'
import pkg from './package.json' with { type: 'json' }

/**
 * Standalone MongoCamp server: the whole API is served by the core, configured through the env variables of the Scala server
 * (`CONNECTION_*`, `AUTH_*`, ...). It listens on `SERVER_INTERFACE:SERVER_PORT` (default `0.0.0.0:8080`) like the Scala server;
 * Nitro's `NITRO_HOST`/`NITRO_PORT` (or `HOST`/`PORT`) win.
 */
let server: Promise<MongocampServer> | undefined

/** `DELETE /system`: close the core (database, timers), then exit. The signals are handled by the Nitro runtime. */
async function shutdown(): Promise<void> {
  try {
    await (await server)?.close()
  }
  finally {
    process.exit(0)
  }
}

function mongocamp(): Promise<MongocampServer> {
  server ??= createMongocampServer({ version: { name: pkg.name, version: pkg.version }, shutdown }).catch((error) => {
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
