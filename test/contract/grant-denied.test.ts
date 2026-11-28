import { describe, expect, it } from 'vitest'
import { bearer, isInProcess, loginToken, request, startExtraServer, target } from './setup/target'

// ported from mongocamp-server `tests/GrantDeniedStatusSuite.scala` (admin, collection and bucket routes)

async function deniedResponse(baseUrl: string) {
  const token = await loginToken(target().testUser, baseUrl)
  return request('/admin/users', { headers: bearer(token) }, baseUrl)
}

describe('status of a missing grant (AUTH_GRANT_DENIED_STATUS)', () => {
  it('answers 401 by default', async () => {
    const response = await deniedResponse(target().baseUrl)
    expect(response.status).toBe(401)
    expect(response.headers.get('x-error-message')).toBe('user not authorized for request')
    expect(response.headers.get('x-error-code')).toBe('4011')
  })

  it.runIf(isInProcess())('answers 403 when configured, a missing or invalid token stays 401', async () => {
    const server = await startExtraServer({ AUTH_GRANT_DENIED_STATUS: 403 })
    try {
      const response = await deniedResponse(server.baseUrl)
      expect(response.status).toBe(403)
      expect(response.headers.get('x-error-message')).toBe('user not authorized for request')
      expect(response.headers.get('x-error-code')).toBe('4011')
      const token403 = await loginToken(target().testUser, server.baseUrl)
      const bucket = await request('/mongodb/buckets/sample-files', { headers: bearer(token403) }, server.baseUrl)
      expect([bucket.status, bucket.headers.get('x-error-message')]).toEqual([403, 'user not authorized for bucket'])
      const collection = await request('/mongodb/collections/pokemon/documents', { headers: bearer(token403) }, server.baseUrl)
      expect([collection.status, collection.headers.get('x-error-message')]).toEqual([403, 'user not authorized for collection'])
      // the session of the user was not touched
      const token = await loginToken(target().testUser, server.baseUrl)
      expect((await request('/auth/authenticated', { headers: bearer(token) }, server.baseUrl)).status).toBe(200)
      expect((await request('/admin/users', { headers: bearer('invalid') }, server.baseUrl)).status).toBe(401)
    }
    finally {
      await server.close()
    }
  })

  it.runIf(isInProcess())('treats any other value as 401', async () => {
    const server = await startExtraServer({ AUTH_GRANT_DENIED_STATUS: 500 })
    try {
      expect((await deniedResponse(server.baseUrl)).status).toBe(401)
    }
    finally {
      await server.close()
    }
  })
})
