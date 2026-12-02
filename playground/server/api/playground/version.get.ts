// 2.8.0: useMongocampEventApi — the generated client in server code (its own name, so editors and type checks do not pick the browser
// useMongocampApi()); with the embedded server the call is answered in-process
import { defineHandler } from 'nitro'

export default defineHandler(async (event) => {
  const { core, version } = await useMongocampEventApi(event).systemApi.version()
  return { version, core: core?.version }
})
