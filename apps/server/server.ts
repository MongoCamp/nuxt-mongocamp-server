import { createMongocampServer } from '@sfxcode/mongocamp-server-core'
import type { MongocampServer } from '@sfxcode/mongocamp-server-core'
import pkg from './package.json' with { type: 'json' }

/**
 * Standalone MongoCamp server: the whole API is served by the core, configured through the env variables of the Scala server
 * (`CONNECTION_*`, `AUTH_*`, ...). Nitro's host/port come from `NITRO_HOST`/`NITRO_PORT` (or `HOST`/`PORT`).
 */
let server: Promise<MongocampServer> | undefined

function mongocamp(): Promise<MongocampServer> {
  server ??= createMongocampServer({ version: { name: pkg.name, version: pkg.version } }).catch((error) => {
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
