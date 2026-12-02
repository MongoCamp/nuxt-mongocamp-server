import { defineHandler } from 'nitro'

// 2.8.0: the generated client in server code under its own name, answered in-process by the embedded core;
// the deprecated name useMongocampApi(event) still resolves to the same composable
export default defineHandler(async (event) => {
  const version = await useMongocampEventApi(event).systemApi.version()
  const deprecated = await useMongocampApi(event).systemApi.version()
  return { core: version.core, same: JSON.stringify(version.core) === JSON.stringify(deprecated.core) }
})
