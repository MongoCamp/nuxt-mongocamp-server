import { describe, expect, expectTypeOf, it } from 'vitest'
import { AdminApi, Configuration, createMongocampApis, keepLongsInJson, keepLongsMiddleware, parseJsonKeepingLongs } from '../src/runtime/client'
import type { GnerateNewApiKeyForUserRequest, GenerateNewApiKeyForUserRequest } from '../src/runtime/client'

// 2.6.0 (plan 07 phase 8): the public client surface

describe('Long-safe JSON', () => {
  it('keeps integers beyond 2^53 exact, everything else as JSON.parse', () => {
    const text = '{"big":9007199254740993,"neg":-9223372036854775808,"safe":9007199254740991,"float":1.5e300,"text":"12345678901234567890 \\" 99999999999999999","list":[1,true,null]}'
    expect(parseJsonKeepingLongs(text)).toEqual({
      big: { $numberLong: '9007199254740993' },
      neg: { $numberLong: '-9223372036854775808' },
      safe: 9007199254740991,
      float: 1.5e300,
      text: '12345678901234567890 " 99999999999999999',
      list: [1, true, null],
    })
    const plain = '{"a":1,"b":"x"}'
    expect(keepLongsInJson(plain)).toBe(plain)
  })

  it('is applied by the middleware to JSON answers through the generated client', async () => {
    const fetchApi = async () => new Response('{"count":9007199254740993}', { headers: { 'content-type': 'application/json' } })
    const configuration = new Configuration({ basePath: 'http://localhost', fetchApi })
    const kept = await createMongocampApis(configuration, { keepLongs: true }).documentApi.countDocumentsRaw({ collectionName: 'c' })
    expect(await kept.raw.json()).toEqual({ count: { $numberLong: '9007199254740993' } })
    const rounded = await createMongocampApis(configuration).documentApi.countDocumentsRaw({ collectionName: 'c' })
    expect(await rounded.raw.json()).toEqual({ count: 9007199254740992 })
    const text = new Response('plain', { headers: { 'content-type': 'text/plain' } })
    expect(await keepLongsMiddleware.post!({ fetch, url: '', init: {}, response: text })).toBeUndefined()
  })
})

describe('createMongocampApis', () => {
  it('builds the 11 APIs on one configuration', () => {
    const apis = createMongocampApis(new Configuration({ basePath: 'http://localhost' }))
    expect(Object.keys(apis)).toHaveLength(11)
    expect(apis.adminApi).toBeInstanceOf(AdminApi)
  })

  it('keeps the misspelled api key call as a deprecated alias', () => {
    expect(AdminApi.prototype.gnerateNewApiKeyForUser).toBe(AdminApi.prototype.generateNewApiKeyForUser)
    expect(AdminApi.prototype.gnerateNewApiKeyForUserRaw).toBe(AdminApi.prototype.generateNewApiKeyForUserRaw)
    expectTypeOf<GnerateNewApiKeyForUserRequest>().toEqualTypeOf<GenerateNewApiKeyForUserRequest>()
  })
})
