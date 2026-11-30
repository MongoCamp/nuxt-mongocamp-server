import { useRequestFetch } from '#app'
import { Configuration } from '../api'
import type { FetchAPI } from '../api'
import { mongocampAppState } from '../utils/appState'
import { createMongocampApis } from '../utils/createMongocampApis'

import { useMongocampUrl } from './mongocampUrl'
import { useMongocampStorage } from './mongocampStorage'

/**
 * The generated clients for the browser and server side rendering, with the token of the session. Created once per Nuxt app and url
 * (2.5.0; before, on every call): the token is read per request, so the clients stay valid after a login or a refresh.
 */
export function useMongocampApi() {
  const url = useMongocampUrl()
  const { apis } = mongocampAppState()
  const known = apis.get(url)
  if (known !== undefined) {
    return known
  }
  const state = useMongocampStorage()

  // a relative url (the embedded server of this app) is answered in-process by Nitro during server side rendering: the native
  // fetch of Nuxt's request fetch gives the Response the generated client expects
  let fetchApi: FetchAPI | undefined
  if (import.meta.server && url?.startsWith('/')) {
    // `native` exists at runtime (ofetch), the Nitro 3 `TypedFetch` type does not declare it
    const requestFetch = useRequestFetch() as unknown as { native: typeof fetch }
    fetchApi = (input, init) => requestFetch.native(input, init)
  }

  const configuration = new Configuration({
    basePath: url,
    ...(fetchApi ? { fetchApi } : {}),
    accessToken: () => state.value.token,
    middleware: [{
      // a 401 means the token itself is invalid/expired, so clear it everywhere.
      // a 403 is left alone here — it usually means "authenticated but missing a grant
      // for this specific action", not "the session is dead".
      post: async ({ response }) => {
        if (response.status === 401 && state.value.token) {
          state.value.token = ''
          state.value.profile = { user: '', isAdmin: false }
        }
        return response
      },
    }],
  })

  const created = createMongocampApis(configuration)
  apis.set(url, created)
  return created
}
