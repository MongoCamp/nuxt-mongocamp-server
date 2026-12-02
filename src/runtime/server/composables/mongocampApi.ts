import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitro/runtime-config'
import { useMongocampServerApi } from './mongocampServerApi'

/**
 * The generated client for the server code (2.8.0 `useMongocampEventApi`), against the external server at the module option `url`; `event`
 * is kept for the signature of the earlier versions. With the embedded server the module registers `server/mongocamp/embedded-api.ts` under
 * this name instead (2.5.0), so an application with an external server does not bundle the core and the MongoDB driver.
 */
export function useMongocampEventApi(_event: H3Event, token?: string) {
  const config = useRuntimeConfig()
  return useMongocampServerApi(config.public.mongocamp?.url, config.mongocampApiKey, token)
}

/**
 * @deprecated since 2.8.0, use `useMongocampEventApi` — in server code the name also matched the browser composable `useMongocampApi()`,
 * so editors and a type check over the whole project picked the wrong one. Removed in 3.0.
 */
export const useMongocampApi = useMongocampEventApi
