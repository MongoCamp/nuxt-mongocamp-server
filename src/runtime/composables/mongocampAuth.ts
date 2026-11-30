import { computed, effectScope, watch } from 'vue'
import { consola } from 'consola'

import type { Login, LoginResult, UserProfile } from '../api'
import { mongocampAppState } from '../utils/appState'
import { toMongocampError } from '../utils/toMongocampError'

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
  }

  const logout = (): void => {
    if (state.value.token)
      authApi.logout().catch(e => consola.error(e))

    state.value.token = ''
    state.value.profile = { user: '', isAdmin: false }
  }

  function startTokenRefresh() {
    if (import.meta.client && refreshToken && auth.timer === undefined)
      auth.timer = setInterval(updateToken, tokenRefreshInterval)
  }

  function stopTokenRefresh() {
    if (auth.timer !== undefined) {
      clearInterval(auth.timer)
      auth.timer = undefined
    }
  }

  async function isAuthenticated() {
    return await authApi.isAuthenticated()
  }

  async function updateToken() {
    try {
      const result: LoginResult = await authApi.refreshToken()
      updateUserState(result)
    }
    catch (e) {
      const error = await toMongocampError(e)
      consola.error(error.message, error.cause)
      if (error.status === 401 || error.status === 403)
        logout()
    }
  }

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
          startTokenRefresh()
        else
          stopTokenRefresh()
      }, { immediate: true })
    })
  }

  const userRoles = computed(() => state.value.profile.roles ?? [])

  const userGrants = computed(() => state.value.profile.grants ?? [])

  return { login, logout, isAuthenticated, isLoggedIn, userRoles, userGrants }
}
