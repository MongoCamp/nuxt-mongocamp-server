import { useRequestFetch } from '#app'
import { Configuration } from '../api'
import type { FetchAPI } from '../api'
import { createMongocampApis } from '../utils/createMongocampApis'

import { useMongocampUrl } from './mongocampUrl'
import { useMongocampStorage } from './mongocampStorage'

export function useMongocampApi() {
  const url = useMongocampUrl()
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

  return createMongocampApis(configuration)
}
