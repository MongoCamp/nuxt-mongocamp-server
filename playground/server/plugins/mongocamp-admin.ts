// the embedded server creates the user admin with a random password (printed at the first start); the playground makes sure the user of
// its .env (MONGOCAMP_ADMIN_USER / MONGOCAMP_ADMIN_PASSWORD) exists as administrator, which also shows how the server code of an
// application reaches the embedded core
import { definePlugin } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'

export default definePlugin(async () => {
  const config = useRuntimeConfig()
  const password = config.public.MONGOCAMP_ADMIN_PASSWORD as string | undefined
  if (!config.mongocampServer.enabled || !password) {
    return
  }
  try {
    const core = await useMongocampCore()
    const holder = core.context.auth.mongoHolder
    if (!holder) {
      return
    }
    const userId = config.public.MONGOCAMP_ADMIN_USER as string || 'admin'
    // the server routes of the playground (/api/mongocamp/users, /roles) call the API with NITRO_MONGOCAMP_API_KEY
    const apiKey = config.mongocampApiKey || null
    if (await holder.findUserOption(userId)) {
      await holder.updatePassword(userId, password)
    }
    else {
      await holder.addUser({ userId, password, apiKey, roles: ['adminRole'] })
      console.info(`[playground] created the administrator ${userId} of .env`)
    }
    if (apiKey) {
      const { database } = core.context
      await database.db().collection(database.internalCollectionName('users')).updateOne({ userId }, { $set: { apiKey } })
    }
    core.events.on('user:login', event => console.info(`[playground] login of ${event.user.userId}`))
  }
  catch (error) {
    // a helper of the playground must never stop the application
    console.warn('[playground] could not prepare the administrator of .env:', error instanceof Error ? error.message : error)
  }
})
