import { describe, expect, it } from 'vitest'
import { isInProcess, request, startExtraServer } from './setup/target'

// ported from mongocamp-server `tests/CorsSuite.scala` (the routes with authentication follow with their phases) and the preflight route of `Server.scala`

// an origin of CORS_ORIGINS_ALLOWED (the default list); 2.5.0: only an allowed origin gets the allow-origin and credentials headers
const origin = 'http://localhost:8080'

function expectCorsHeaders(response: Response) {
  expect(response.headers.get('access-control-allow-origin')).toBeTruthy()
  expect(response.headers.get('access-control-allow-headers')).toBeTruthy()
  expect(response.headers.get('access-control-expose-headers')).toContain('x-pagination-count-rows')
  expect(response.headers.get('access-control-allow-credentials')).toBe('true')
}

describe('CORS', () => {
  it('successful responses have cors headers', async () => {
    const response = await request('/version', { headers: { Origin: origin } })
    expect(response.status).toBe(200)
    expectCorsHeaders(response)
  })

  it('error responses have cors headers', async () => {
    const response = await request('/does/not/exist', { headers: { Origin: origin } })
    expect(response.status).toBe(404)
    expectCorsHeaders(response)
  })

  it('answers a preflight request on any path', async () => {
    const response = await request('/mongodb/collections', {
      method: 'OPTIONS',
      headers: { 'Origin': origin, 'Access-Control-Request-Method': 'GET' },
    })
    expect(response.status).toBe(200)
    expectCorsHeaders(response)
    expect(response.headers.get('access-control-allow-methods')).toBe('OPTIONS, POST, PUT, PATCH, GET, DELETE')
  })

  it('answers with an allowed origin', async () => {
    const response = await request('/version', { headers: { Origin: 'http://not-allowed.test' } })
    expect(response.headers.get('access-control-allow-origin')).not.toBe('http://not-allowed.test')
  })

  // 2.5.0 (plan 06): CORS by the spec
  it('gives an origin that is not allowed no allow-origin and no credentials (before 2.5: the first allowed origin)', async () => {
    const response = await request('/version', { headers: { Origin: 'http://not-allowed.test' } })
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('access-control-allow-credentials')).toBeNull()
    expect(response.headers.get('vary')).toContain('Origin')
  })

  it('echoes an allowed origin with credentials and Vary: Origin', async () => {
    const response = await request('/version', { headers: { Origin: origin } })
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
    expect(response.headers.get('vary')).toContain('Origin')
  })

  it('takes only the origin of a referer, not its path', async () => {
    const response = await request('/version', { headers: { Referer: `${origin}/some/page?x=1` } })
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
  })

  it.runIf(isInProcess())('allows any origin without credentials when CORS_ORIGINS_ALLOWED is empty', async () => {
    const server = await startExtraServer({ CORS_ORIGINS_ALLOWED: [] })
    try {
      const response = await request('/version', { headers: { Origin: 'http://anywhere.test' } }, server.baseUrl)
      expect(response.headers.get('access-control-allow-origin')).toBe('*')
      expect(response.headers.get('access-control-allow-credentials')).toBeNull()
    }
    finally {
      await server.close()
    }
  })
})

describe('common headers (HeadersInterceptor)', () => {
  it('names the server and gives every response a request id', async () => {
    const first = await request('/version')
    const second = await request('/version')
    expect(first.headers.get('server')).toMatch(/^.+\/\d+\.\d+\.\d+/)
    expect(first.headers.get('x-request-id')).toMatch(/^[A-Z0-9]{10}$/i)
    expect(first.headers.get('x-request-id')).not.toBe(second.headers.get('x-request-id'))
  })

  it.runIf(isInProcess())('SERVER_HEADER_ENABLED=false hides the name and version (2.5.0)', async () => {
    const server = await startExtraServer({ SERVER_HEADER_ENABLED: false })
    try {
      const response = await request('/version', {}, server.baseUrl)
      expect(response.headers.get('server')).toBeNull()
      expect(response.headers.get('x-request-id')).toBeTruthy()
    }
    finally {
      await server.close()
    }
  })
})
