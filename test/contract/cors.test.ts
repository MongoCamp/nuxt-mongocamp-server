import { describe, expect, it } from 'vitest'
import { request } from './setup/target'

// ported from mongocamp-server `tests/CorsSuite.scala` (the routes with authentication follow with their phases) and the preflight route of `Server.scala`

const origin = 'http://localhost:3000'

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
})

describe('common headers (HeadersInterceptor)', () => {
  it('names the server and gives every response a request id', async () => {
    const first = await request('/version')
    const second = await request('/version')
    expect(first.headers.get('server')).toMatch(/^.+\/\d+\.\d+\.\d+/)
    expect(first.headers.get('x-request-id')).toMatch(/^[A-Z0-9]{10}$/i)
    expect(first.headers.get('x-request-id')).not.toBe(second.headers.get('x-request-id'))
  })
})
