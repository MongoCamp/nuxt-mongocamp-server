import { Configuration } from '../../api'
import type { FetchAPI } from '../../api'
import { createMongocampApis } from '../../utils/createMongocampApis'

export function useMongocampServerApi(url: string, key?: string, token?: string, fetchApi?: FetchAPI) {
  const credentials = key && key.length > 0
    ? { apiKey: key }
    : token && token.length > 0 ? { accessToken: token } : {}
  return createMongocampApis(new Configuration({ basePath: url, ...credentials, ...(fetchApi ? { fetchApi } : {}) }))
}
