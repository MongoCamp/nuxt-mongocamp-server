import { collections } from '@sfxcode/mongocamp-server-core'
import { definePlugin } from 'nitro'
import { declarations } from '../collections'

/** The declared collections of `collections/index.ts`, registered when the server is ready (validation and the validators of MongoDB). */
export default definePlugin((nitroApp) => {
  nitroApp.hooks?.hook('mongocamp:ready', async (server) => {
    if (declarations.length > 0) {
      await server.use(collections(declarations.map(definition => ({ ...definition, source: definition.source ?? 'apps/server/collections' }))))
    }
  })
})
