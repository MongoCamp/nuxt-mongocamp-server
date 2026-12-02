import { Configuration } from '../../api'
import type { FetchAPI } from '../../api'
import { createMongocampApis } from '../../utils/createMongocampApis'

let precedenceExplained = false

/**
 * The generated client for server code. With an api key the calls run with the rights of the key's user, also when a token is given (the
 * key wins, as since 1.x); in development a warning says so once (2.5.0).
 */
export function useMongocampServerApi(url: string, key?: string, token?: string, fetchApi?: FetchAPI) {
  if (import.meta.dev && key && token && !precedenceExplained) {
    precedenceExplained = true
    console.warn('[mongocamp] useMongocampEventApi: the api key of the module options wins over the token of the user; the calls run with the rights of the key\'s user')
  }
  const credentials = key && key.length > 0
    ? { apiKey: key }
    : token && token.length > 0 ? { accessToken: token } : {}
  return createMongocampApis(new Configuration({ basePath: url, ...credentials, ...(fetchApi ? { fetchApi } : {}) }))
}
