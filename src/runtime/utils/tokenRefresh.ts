/**
 * The token refresh timer of `useMongocampAuth()` as a pure function (3.0.0): the composable passes `import.meta.client`, which is a
 * compile-time constant and cannot be set in unit tests; the tests pass `isClient` and fake timers.
 */

export interface TokenRefreshState {
  timer?: ReturnType<typeof setInterval> | undefined
}

export interface TokenRefreshOptions {
  /** Only a browser refreshes (no timer during SSR). */
  isClient: boolean
  /** `refreshToken` of the module options. */
  enabled: boolean
  /** `tokenRefreshInterval` of the module options in milliseconds. */
  intervalMs: number
  /** Answers the new token; a failure is passed to `onError`. */
  refresh: () => Promise<void>
  /** Called with the error of a failed refresh (the composable logs out on 401/403). */
  onError: (error: unknown) => Promise<void> | void
  /** Where the one timer of the app is kept. */
  state: TokenRefreshState
}

export interface TokenRefresh {
  /** Starts the timer when it runs in a browser, is enabled and does not run already. */
  start: () => void
  stop: () => void
  /** One refresh now (what the timer calls). */
  tick: () => Promise<void>
}

export function scheduleRefresh(options: TokenRefreshOptions): TokenRefresh {
  const tick = async () => {
    try {
      await options.refresh()
    }
    catch (error) {
      await options.onError(error)
    }
  }
  const stop = () => {
    if (options.state.timer !== undefined) {
      clearInterval(options.state.timer)
      options.state.timer = undefined
    }
  }
  const start = () => {
    if (options.isClient && options.enabled && options.state.timer === undefined) {
      options.state.timer = setInterval(() => void tick(), options.intervalMs)
    }
  }
  return { start, stop, tick }
}
