import type { EffectScope, Ref } from 'vue'
import type { CollectionDeclaration } from '../api'
import type { createMongocampApis } from './createMongocampApis'
import { useNuxtApp } from '#app'

/**
 * The state of the module that must not outlive one Nuxt app (2.5.0): on the server a Nuxt app is one request, so nothing of a user (the
 * declarations their grants could read, the clients with their token, timers) is shared with the request of another user; in the browser
 * there is one app. Kept in a `WeakMap` by app: it ends with the request, nothing is serialized into the payload (unlike `useState`).
 */
export interface MongocampAppState {
  /** The declarations of the collections by `url|name`; `null`: not declared (404). A failed lookup is not kept. */
  declarations: Map<string, Ref<CollectionDeclaration | null | undefined>>
  /** The generated clients by url (the token is read per request). */
  apis: Map<string, ReturnType<typeof createMongocampApis>>
  /** The token refresh of the session: one timer and one watcher per app, however many components use `useMongocampAuth()`. */
  auth: { timer?: ReturnType<typeof setInterval>, scope?: EffectScope }
}

const states = new WeakMap<object, MongocampAppState>()

/** The state of the current Nuxt app. */
export function mongocampAppState(): MongocampAppState {
  const app = useNuxtApp()
  let state = states.get(app)
  if (state === undefined) {
    state = { declarations: new Map(), apis: new Map(), auth: {} }
    states.set(app, state)
  }
  return state
}
