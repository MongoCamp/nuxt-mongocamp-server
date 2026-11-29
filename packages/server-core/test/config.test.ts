import { describe, expect, it } from 'vitest'
import { ConfigKeys } from '../src/config/definitions'
import { formatDuration, parseDuration } from '../src/config/duration'
import { ConfigStore, ConfigurationError } from '../src/config/store'
import { connectionUriFromConfig } from '../src/database'

describe('parseDuration', () => {
  it.each([
    ['6h', 21_600_000],
    ['60s', 60_000],
    ['6 hours', 21_600_000],
    ['1 minute', 60_000],
    ['5m', 300_000],
    ['100 millis', 100],
    ['250ms', 250],
    ['1.5 seconds', 1_500],
    ['2 days', 172_800_000],
  ])('reads %s', (input, expected) => {
    expect(parseDuration(input)).toBe(expected)
  })

  it.each(['', 'six hours', '6', '6 fortnights', 'h6'])('rejects %j', (input) => {
    expect(parseDuration(input)).toBeUndefined()
  })

  it('formats like Scala Duration.toString with the largest exact unit', () => {
    expect(formatDuration(21_600_000)).toBe('6 hours')
    expect(formatDuration(60_000)).toBe('1 minute')
    expect(formatDuration(90_000)).toBe('90 seconds')
    expect(formatDuration(1_500)).toBe('1500 milliseconds')
  })
})

describe('ConfigStore', () => {
  it('uses the reference.conf defaults without env', () => {
    const config = new ConfigStore({ env: {} })
    expect(config.string(ConfigKeys.ConnectionDatabase)).toBe('mongocamp')
    expect(config.number(ConfigKeys.ConnectionPort)).toBe(27017)
    expect(config.string(ConfigKeys.AuthPrefix)).toBe('mc_')
    expect(config.number(ConfigKeys.AuthExpiringDuration)).toBe(6 * 3_600_000)
    expect(config.number(ConfigKeys.AuthGrantDeniedStatus)).toBe(403)
    expect(config.boolean(ConfigKeys.AuthBearer)).toBe(true)
    expect(config.list(ConfigKeys.AggregationStagesDenied)).toContain('$out')
    expect(config.optional(ConfigKeys.ConnectionUsername)).toBeUndefined()
  })

  it('generates a random 32 character secret when none is configured', () => {
    const a = new ConfigStore({ env: {} }).string(ConfigKeys.AuthSecret)
    const b = new ConfigStore({ env: {} }).string(ConfigKeys.AuthSecret)
    expect(a).toMatch(/^[A-Z0-9]{32}$/i)
    expect(a).not.toBe(b)
  })

  it('parses env values by type', () => {
    const config = new ConfigStore({
      env: {
        CONNECTION_PORT: '27018',
        AUTH_CACHE_DB: 'FALSE',
        AUTH_EXPIRING_DURATION: '30m',
        CORS_ORIGINS_ALLOWED: '["http://a.test","http://b.test"]',
        AGGREGATION_STAGES_DENIED: '$out, $merge',
        CONNECTION_USERNAME: '',
      },
    })
    expect(config.number(ConfigKeys.ConnectionPort)).toBe(27018)
    expect(config.boolean(ConfigKeys.AuthCacheDb)).toBe(false)
    expect(config.number(ConfigKeys.AuthExpiringDuration)).toBe(1_800_000)
    expect(config.list(ConfigKeys.CorsOriginsAllowed)).toEqual(['http://a.test', 'http://b.test'])
    expect(config.list(ConfigKeys.AggregationStagesDenied)).toEqual(['$out', '$merge'])
    expect(config.optional(ConfigKeys.ConnectionUsername)).toBeUndefined()
  })

  it('lets env override programmatic values', () => {
    const config = new ConfigStore({
      env: { CONNECTION_DATABASE: 'from-env' },
      values: { CONNECTION_DATABASE: 'from-options', AUTH_SECRET: 'from-options', AUTH_APIKEYLENGTH: 48 },
    })
    expect(config.string(ConfigKeys.ConnectionDatabase)).toBe('from-env')
    expect(config.string(ConfigKeys.AuthSecret)).toBe('from-options')
    expect(config.number(ConfigKeys.AuthApiKeyLength)).toBe(48)
  })

  it('fails with the key name on invalid values', () => {
    expect(() => new ConfigStore({ env: { SERVER_PORT: 'eighty' } })).toThrow(ConfigurationError)
    expect(() => new ConfigStore({ env: { AUTH_BASIC: 'yes' } })).toThrow(/AUTH_BASIC/)
    expect(() => new ConfigStore({ env: { AUTH_EXPIRING_DURATION: 'soon' } })).toThrow(/AUTH_EXPIRING_DURATION/)
  })
})

describe('connectionUriFromConfig', () => {
  it('builds a uri without credentials', () => {
    expect(connectionUriFromConfig(new ConfigStore({ env: {} }))).toBe('mongodb://localhost:27017')
  })

  it('encodes credentials and uses the auth database', () => {
    const config = new ConfigStore({ env: { CONNECTION_USERNAME: 'us@r', CONNECTION_PASSWORD: 'p:w/d', CONNECTION_AUTHDB: 'auth' } })
    expect(connectionUriFromConfig(config)).toBe('mongodb://us%40r:p%3Aw%2Fd@localhost:27017/?authSource=auth')
  })
})
