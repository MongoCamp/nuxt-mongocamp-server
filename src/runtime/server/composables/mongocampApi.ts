import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitro/runtime-config'
import type { EmbeddedServerConfig } from '../mongocamp/core'
import { useMongocampCore } from '../mongocamp/core'
import { useMongocampServerApi } from './mongocampServerApi'

/** Base of the in-process calls of the embedded server; the host is never contacted. */
const EmbeddedBase = 'http://mongocamp.embedded'

/** The generated client for the server code; `event` is kept for the signature of the earlier versions. */
export function useMongocampApi(_event: H3Event, token?: string) {
  const config = useRuntimeConfig()
  const apiKey = config.mongocampApiKey
  const embedded = config.mongocampServer as EmbeddedServerConfig | undefined
  if (embedded?.enabled) {
    // the embedded server answers in-process: no network hop to the own Nitro
    const fetchApi = async (input: RequestInfo | URL, init?: RequestInit) => (await useMongocampCore(embedded)).fetch(new Request(input, init))
    return useMongocampServerApi(EmbeddedBase, apiKey, token, fetchApi)
  }
  return useMongocampServerApi(config.public.mongocamp?.url, apiKey, token)
}
