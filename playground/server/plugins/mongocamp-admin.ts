// the embedded server creates the user admin with a random password (printed at the first start); the playground makes sure the user of
// its .env (MONGOCAMP_ADMIN_USER / MONGOCAMP_ADMIN_PASSWORD) exists as administrator. It shows the Nitro 3 way to extend the server: a
// plain Nitro plugin on the hooks `mongocamp:ready` (the started server, awaited before the first request), `mongocamp:<event>` and the
// before-hooks of the writes (`mongocamp:document:beforeInsert`, ..., awaited, may change the write or refuse it by throwing).
import { definePlugin } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'

export default definePlugin((nitroApp) => {
  const config = useRuntimeConfig()
  const { user: userId, password } = config.playgroundAdmin as { user: string, password: string }

  nitroApp.hooks?.hook('mongocamp:ready', async (server) => {
    if (!password) {
      return
    }
    try {
      const holder = server.context.auth.mongoHolder
      if (!holder) {
        return
      }
      // the api key of .env (NITRO_MONGOCAMP_API_KEY) belongs to this administrator: server code may call the API with it
      const apiKey = config.mongocampApiKey || null
      if (await holder.findUserOption(userId)) {
        await holder.updatePassword(userId, password)
      }
      else {
        await holder.addUser({ userId, password, apiKey, roles: ['adminRole'] })
        console.info(`[playground] created the administrator ${userId} of .env`)
      }
      if (apiKey) {
        const { database } = server.context
        await database.db().collection(database.internalCollectionName('users')).updateOne({ userId }, { $set: { apiKey } })
      }
    }
    catch (error) {
      // a helper of the playground must never stop the application
      console.warn('[playground] could not prepare the administrator of .env:', error instanceof Error ? error.message : error)
    }
  })

  nitroApp.hooks?.hook('mongocamp:user:login', (event) => {
    console.info(`[playground] login of ${event.user.userId}`)
  })

  // every document inserted through the API notes who created it; a hook that throws a MongocampError refuses the write instead
  nitroApp.hooks?.hook('mongocamp:document:beforeInsert', ({ documents, user, collectionName }) => {
    if (collectionName.startsWith('playground_')) {
      for (const document of documents) {
        document.createdBy = user.userId
      }
    }
  })
})
