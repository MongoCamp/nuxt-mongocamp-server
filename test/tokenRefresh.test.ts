import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TokenRefreshState } from '../src/runtime/utils/tokenRefresh'
import { scheduleRefresh } from '../src/runtime/utils/tokenRefresh'

// 3.0.0 (plan 12 phase 3): the refresh timer of useMongocampAuth, testable without import.meta.client

describe('scheduleRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function setup(overrides: { isClient?: boolean, enabled?: boolean, refresh?: () => Promise<void> } = {}) {
    const state: TokenRefreshState = {}
    const refresh = vi.fn(overrides.refresh ?? (async () => undefined))
    const onError = vi.fn()
    const timer = scheduleRefresh({ isClient: overrides.isClient ?? true, enabled: overrides.enabled ?? true, intervalMs: 1000, state, refresh, onError })
    return { state, refresh, onError, timer }
  }

  it('refreshes every interval, before the token expires', async () => {
    const { refresh, timer } = setup()
    timer.start()
    await vi.advanceTimersByTimeAsync(999)
    expect(refresh).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(refresh).toHaveBeenCalledTimes(3)
    timer.stop()
  })

  it('starts no timer on the server or when disabled', async () => {
    for (const options of [{ isClient: false }, { enabled: false }]) {
      const { state, refresh, timer } = setup(options)
      timer.start()
      expect(state.timer).toBeUndefined()
      await vi.advanceTimersByTimeAsync(5000)
      expect(refresh).not.toHaveBeenCalled()
    }
  })

  it('passes a failed refresh to onError (the composable logs out)', async () => {
    const failure = new Error('401')
    const { onError, timer } = setup({ refresh: async () => {
      throw failure
    } })
    timer.start()
    await vi.advanceTimersByTimeAsync(1000)
    expect(onError).toHaveBeenCalledWith(failure)
    timer.stop()
  })

  it('keeps one timer; a new login after logout starts a fresh one', async () => {
    const { state, refresh, timer } = setup()
    timer.start()
    const first = state.timer
    timer.start()
    expect(state.timer).toBe(first)
    await vi.advanceTimersByTimeAsync(600)
    timer.stop()
    expect(state.timer).toBeUndefined()
    timer.start()
    expect(state.timer).not.toBe(first)
    await vi.advanceTimersByTimeAsync(600)
    expect(refresh).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(400)
    expect(refresh).toHaveBeenCalledTimes(1)
    timer.stop()
  })
})
