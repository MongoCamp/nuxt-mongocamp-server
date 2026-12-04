import { defineHandler } from 'nitro'

// 2.8.0: the generated client in server code under its own name, answered in-process by the embedded core (3.0.0: the old server name
// useMongocampApi(event) is removed)
export default defineHandler(async (event) => {
  const version = await useMongocampEventApi(event).systemApi.version()
  return { core: version.core }
})
