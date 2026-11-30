import { describe, expect, it } from 'vitest'
import { sameSecret } from '../src/auth/password'
import { requestOrigin } from '../src/http/cors'

describe('constant-time comparison of secrets (2.5.0)', () => {
  it('compares texts of any length', () => {
    expect(sameSecret('key-1', 'key-1')).toBe(true)
    expect(sameSecret('key-1', 'key-2')).toBe(false)
    expect(sameSecret('short', 'a much longer key')).toBe(false)
    expect(sameSecret('', '')).toBe(true)
  })
})

describe('the origin of a request', () => {
  const origin = (headers: Record<string, string>) => requestOrigin(new Request('http://server.test/x', { headers }))

  it('is the origin header, else the origin of the referer without its path', () => {
    expect(origin({ origin: 'http://a.test' })).toBe('http://a.test')
    expect(origin({ referer: 'https://b.test:8443/page/sub?q=1#h' })).toBe('https://b.test:8443')
    expect(origin({ referer: 'not a url' })).toBeUndefined()
    expect(origin({})).toBeUndefined()
  })
})
