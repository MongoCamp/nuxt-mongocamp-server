import { computed, effectScope, watch } from 'vue'
import { consola } from 'consola'

import type { Login, LoginResult, UserProfile } from '../api'
import { mongocampAppState } from '../utils/appState'
import { toMongocampError } from '../utils/toMongocampError'
import { scheduleRefresh } from '../utils/tokenRefresh'

import { useMongocampApi } from './mongocampApi'
import { useMongocampStorage } from './mongocampStorage'
import { useRuntimeConfig } from '#app'

export function useMongocampAuth() {
  const config = useRuntimeConfig()
  const refreshToken: boolean = config.public.mongocamp?.refreshToken
  const tokenRefreshInterval: number = config.public.mongocamp?.tokenRefreshInterval

  const state = useMongocampStorage()
  const { authApi } = useMongocampApi()

  // one timer per app (2.5.0: not in useState, which put the id into the payload), however many components call useMongocampAuth()
  const { auth } = mongocampAppState()

  function updateUserState(result: LoginResult) {
    state.value.token = (result.authToken)
    state.value.profile = result.userProfile
    // 3.0.0: a session of the server (AUTH_SESSIONS); its refresh token is the httpOnly cookie of the server
    if (result.sessionId !== undefined)
      state.value.session = result.sessionId
  }

  const logout = (): void => {
    if (state.value.token)
      // 3.0: an expired or revoked token answers 401 — the session ends anyway, nothing to report
      authApi.logout().catch(async (e) => {
        const error = await toMongocampError(e)
        if (error.status !== 401)
          consola.error(error.message, error.cause)
      })

    state.value.token = ''
    state.value.profile = { user: '', isAdmin: false }
    state.value.session = undefined
  }

  async function isAuthenticated() {
    return await authApi.isAuthenticated()
  }

  const refresh = scheduleRefresh({
    isClient: Boolean(import.meta.client),
    enabled: Boolean(refreshToken),
    intervalMs: tokenRefreshInterval,
    state: auth,
    // 3.0.0: with a session the rotating refresh token (the httpOnly cookie goes with a same-origin request: the embedded server or a
    // proxy), else the refresh of 2.x
    refresh: async () => updateUserState(state.value.session
      ? await authApi.refreshSessionToken({ refreshTokenRequest: {} })
      : await authApi.refreshToken()),
    onError: async (e) => {
      const error = await toMongocampError(e)
      // 3.0: an ended session (401 / 403) is expected, the user is logged out; anything else is an error
      if (error.status === 401 || error.status === 403) {
        consola.info(`[mongocamp] the session ended (${error.status}), logged out`)
        logout()
      }
      else {
        consola.error(error.message, error.cause)
      }
    },
  })

  const login = async (loginId: string, loginPassword: string): Promise<UserProfile> => {
    logout()
    const login: Login = { userId: loginId, password: loginPassword }
    const result: LoginResult = await authApi.login({ login })
    updateUserState(result)

    return result.userProfile
  }

  const isLoggedIn = computed(() => (state.value.token?.length ?? 0) > 0)

  // the refresh follows the login state: one watcher per app, in a detached scope (2.5.0: before, one per caller, and it ended with the
  // component of the first caller)
  if (import.meta.client && auth.scope === undefined) {
    auth.scope = effectScope(true)
    auth.scope.run(() => {
      watch(isLoggedIn, (loggedIn) => {
        if (loggedIn)
          refresh.start()
        else
          refresh.stop()
      }, { immediate: true })
    })
  }

  const userRoles = computed(() => state.value.profile.roles ?? [])

  const userGrants = computed(() => state.value.profile.grants ?? [])

  return { login, logout, isAuthenticated, isLoggedIn, userRoles, userGrants }
}
