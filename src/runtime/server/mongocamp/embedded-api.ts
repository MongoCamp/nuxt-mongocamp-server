import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitro/runtime-config'
import { useMongocampServerApi } from '../composables/mongocampServerApi'
import type { EmbeddedServerConfig } from './core'
import { useMongocampCore } from './core'

/** Base of the in-process calls of the embedded server; the host is never contacted. */
const EmbeddedBase = 'http://mongocamp.embedded'

/**
 * `useMongocampEventApi(event, token?)` of an application with the embedded server: the generated client, answered in-process by the core
 * (no network hop to the own Nitro). Registered by the module instead of `server/composables/mongocampApi.ts` when `server.enabled`.
 */
export function useMongocampEventApi(_event: H3Event, token?: string) {
  const config = useRuntimeConfig()
  const embedded = config.mongocampServer as EmbeddedServerConfig | undefined
  const fetchApi = async (input: RequestInfo | URL, init?: RequestInit) => (await useMongocampCore(embedded)).fetch(new Request(input, init))
  return useMongocampServerApi(EmbeddedBase, config.mongocampApiKey, token, fetchApi)
}

/**
 * @deprecated since 2.8.0, use `useMongocampEventApi` — in server code the name also matched the browser composable `useMongocampApi()`,
 * so editors and a type check over the whole project picked the wrong one. Removed in 3.0.
 */
export const useMongocampApi = useMongocampEventApi
