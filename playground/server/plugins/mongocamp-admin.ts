// the embedded server creates the user admin with a random password (printed at the first start); the playground sets the password of
// its .env (MONGOCAMP_ADMIN_PASSWORD), which also shows how the server code of an application reaches the embedded core
import { definePlugin } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'

export default definePlugin(async () => {
  const config = useRuntimeConfig()
  const password = config.public.MONGOCAMP_ADMIN_PASSWORD as string | undefined
  if (!config.mongocampServer.enabled || !password) {
    return
  }
  const core = await useMongocampCore()
  const userId = config.public.MONGOCAMP_ADMIN_USER as string || 'admin'
  await core.context.auth.mongoHolder?.updatePassword(userId, password)
  // the server routes of the playground (/api/mongocamp/users, /roles) call the API with NITRO_MONGOCAMP_API_KEY
  if (config.mongocampApiKey) {
    const { database } = core.context
    await database.db().collection(database.internalCollectionName('users')).updateOne({ userId }, { $set: { apiKey: config.mongocampApiKey } })
  }
  core.events.on('user:login', event => console.info(`[playground] login of ${event.user.userId}`))
})
