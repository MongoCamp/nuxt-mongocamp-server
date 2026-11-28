import { createMongocampServer } from '@sfxcode/mongocamp-server-core'
import type { MongocampServer } from '@sfxcode/mongocamp-server-core'
import pkg from './package.json' with { type: 'json' }

/**
 * Standalone MongoCamp server: the whole API is served by the core, configured through the env variables of the Scala server
 * (`CONNECTION_*`, `AUTH_*`, ...). Nitro's host/port come from `NITRO_HOST`/`NITRO_PORT` (or `HOST`/`PORT`).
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
  async fetch(request: Request): Promise<Response> {
    return (await mongocamp()).fetch(request)
  },
}
