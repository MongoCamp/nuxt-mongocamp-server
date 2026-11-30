import { describe, expect, it } from 'vitest'
import { ChangeStreamProbeRetryMillis, changeStreamProbe } from '../src/routes/watch'

describe('the change stream probe (2.5.0)', () => {
  it('keeps a positive answer', async () => {
    let calls = 0
    let clock = 0
    const probe = changeStreamProbe(async () => {
      calls++
      return true
    }, () => clock)
    expect(await probe()).toBe(true)
    clock += ChangeStreamProbeRetryMillis * 10
    expect(await probe()).toBe(true)
    expect(calls).toBe(1)
  })

  it('asks again after a negative or failed answer once the retry time is over', async () => {
    const answers: Array<boolean | Error> = [new Error('no connection'), false, true]
    let clock = 0
    const probe = changeStreamProbe(async () => {
      const answer = answers.shift()!
      if (answer instanceof Error) {
        throw answer
      }
      return answer
    }, () => clock)
    expect(await probe()).toBe(false)
    clock += ChangeStreamProbeRetryMillis - 1
    expect(await probe()).toBe(false)
    expect(answers).toHaveLength(2)
    clock += 1
    expect(await probe()).toBe(false)
    expect(answers).toHaveLength(1)
    clock += ChangeStreamProbeRetryMillis
    expect(await probe()).toBe(true)
    clock += ChangeStreamProbeRetryMillis
    expect(await probe()).toBe(true)
    expect(answers).toHaveLength(0)
  })
})
