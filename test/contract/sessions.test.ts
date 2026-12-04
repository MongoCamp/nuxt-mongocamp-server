import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, request, startExtraServer } from './setup/target'

// 3.0.0 (plan 12 phase 23): opt-in sessions (AUTH_SESSIONS) with rotating refresh tokens, reuse detection, list and revoke; off, the
// login answers as in 2.x and the routes do not exist

interface LoginAnswer { authToken: string, refreshToken?: string, sessionId?: string, refreshExpirationDate?: string }

describe.runIf(isInProcess())('sessions with refresh rotation', () => {
  const userId = `session_${randomBytes(3).toString('hex')}`
  let server: ExtraServer
  let admin: string
  const json = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }, server.baseUrl)
  // a client without cookies asks for the refresh token in the body
  const login = async (userAgent = 'test-agent'): Promise<{ answer: LoginAnswer, cookie: string | null }> => {
    const response = await json('POST', '/auth/login', { userId, password: 'session-password' }, { 'user-agent': userAgent, 'x-mongocamp-refresh-token': 'body' })
    expect(response.status).toBe(200)
    return { answer: await response.json() as LoginAnswer, cookie: response.headers.get('set-cookie') }
  }
  const refresh = (refreshToken: string) => json('POST', '/auth/refresh-token', { refreshToken })

  beforeAll(async () => {
    server = await startExtraServer({ AUTH_SESSIONS: true, AUTH_REFRESH_GRACE_DURATION: '1s' })
    admin = await loginToken(adminCredentials, server.baseUrl)
    expect((await json('PUT', '/admin/users', { userId, password: 'session-password', roles: [] }, bearer(admin))).status).toBe(200)
  })
  afterAll(async () => {
    await json('DELETE', `/admin/users/${userId}`, undefined, bearer(admin)).catch(() => undefined)
    await server?.close()
  })

  it('answers a refresh token as body field and httpOnly cookie; the capabilities name the feature', async () => {
    const { answer, cookie } = await login()
    expect(answer.refreshToken).toMatch(/^[\w-]{40,}$/)
    expect(answer.sessionId).toBeDefined()
    expect(cookie).toContain(`mongocamp_refresh=${answer.refreshToken}`)
    expect(cookie).toMatch(/HttpOnly/)
    expect(cookie).toMatch(/SameSite=Strict/)
    expect(cookie).toMatch(/Path=\/auth/)
    const capabilities = await (await json('GET', '/system/capabilities', undefined, bearer(answer.authToken))).json() as { features: string[] }
    expect(capabilities.features).toContain('authSessions')
  })

  it('gives a browser the refresh token as cookie only: no answer has it in the body', async () => {
    const response = await json('POST', '/auth/login', { userId, password: 'session-password' })
    const answer = await response.json() as LoginAnswer
    expect(answer.refreshToken).toBeUndefined()
    expect(answer.sessionId).toBeDefined()
    const cookie = /mongocamp_refresh=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')![1]!
    const refreshed = await request('/auth/refresh-token', { method: 'POST', headers: { cookie: `mongocamp_refresh=${cookie}` } }, server.baseUrl)
    expect(refreshed.status).toBe(200)
    expect(await refreshed.json()).not.toHaveProperty('refreshToken')
    const next = /mongocamp_refresh=([^;]+)/.exec(refreshed.headers.get('set-cookie') ?? '')![1]!
    expect(next).not.toBe(cookie)
  })

  it('rotates: a new access and refresh token; the old refresh token used again revokes the session', async () => {
    const { answer } = await login()
    const first = await refresh(answer.refreshToken!)
    expect(first.status).toBe(200)
    const rotated = await first.json() as LoginAnswer
    expect(rotated.refreshToken).not.toBe(answer.refreshToken)
    expect(rotated.sessionId).toBe(answer.sessionId)
    expect((await request('/auth/profile', { headers: bearer(rotated.authToken) }, server.baseUrl)).status).toBe(200)
    // the next token is fine, then the old one comes back after the grace: reuse
    const second = await (await refresh(rotated.refreshToken!)).json() as LoginAnswer
    await new Promise(resolve => setTimeout(resolve, 1100))
    const reused = await refresh(answer.refreshToken!)
    expect(reused.status).toBe(401)
    expect((await reused.json() as { code: number }).code).toBe(4014)
    // the whole session is gone: its newest refresh token and its access tokens
    expect((await refresh(second.refreshToken!)).status).toBe(401)
    expect((await request('/auth/profile', { headers: bearer(second.authToken) }, server.baseUrl)).status).toBe(401)
  })

  it('gives two tabs that refresh with the same token at once an access token each (grace), without revoking', async () => {
    const { answer } = await login()
    const [a, b] = await Promise.all([refresh(answer.refreshToken!), refresh(answer.refreshToken!)])
    expect([a.status, b.status]).toEqual([200, 200])
    const answers = [await a.json(), await b.json()] as LoginAnswer[]
    // one rotated, the other got an access token only
    expect(answers.filter(item => item.refreshToken !== undefined)).toHaveLength(1)
    const next = answers.find(item => item.refreshToken !== undefined)!.refreshToken!
    expect((await refresh(next)).status).toBe(200)
  })

  it('lists and revokes sessions, logout ends the session, the cookie works without a body', async () => {
    const one = await login('browser one')
    const two = await login('browser two')
    const listed = await (await json('GET', '/auth/sessions', undefined, bearer(one.answer.authToken))).json() as Array<{ id: string, userAgent: string, current: boolean }>
    expect(listed.find(session => session.id === one.answer.sessionId)).toMatchObject({ userAgent: 'browser one', current: true })
    expect(listed.find(session => session.id === two.answer.sessionId)).toMatchObject({ userAgent: 'browser two', current: false })
    expect((await json('DELETE', `/auth/sessions/${two.answer.sessionId}`, undefined, bearer(one.answer.authToken))).status).toBe(200)
    expect((await request('/auth/profile', { headers: bearer(two.answer.authToken) }, server.baseUrl)).status).toBe(401)
    expect((await json('DELETE', '/auth/sessions/unknown', undefined, bearer(one.answer.authToken))).status).toBe(404)
    // the refresh with the cookie only (and the header: this client keeps the token in the body)
    const byCookie = await request('/auth/refresh-token', { method: 'POST', headers: { 'cookie': `mongocamp_refresh=${one.answer.refreshToken}`, 'x-mongocamp-refresh-token': 'body' } }, server.baseUrl)
    expect(byCookie.status).toBe(200)
    const renewed = await byCookie.json() as LoginAnswer
    const logout = await json('POST', '/auth/logout', undefined, bearer(renewed.authToken))
    expect(logout.headers.get('set-cookie')).toMatch(/mongocamp_refresh=;.*Max-Age=0/)
    expect((await refresh(renewed.refreshToken!)).status).toBe(401)
  })

  it('ends every session when the user is disabled; a disabled user cannot refresh', async () => {
    const { answer } = await login()
    expect((await json('PATCH', `/admin/users/${userId}`, { disabled: true }, bearer(admin))).status).toBe(200)
    expect((await refresh(answer.refreshToken!)).status).toBe(401)
    await json('PATCH', `/admin/users/${userId}`, { disabled: false }, bearer(admin))
  })
})

describe.runIf(isInProcess())('without AUTH_SESSIONS', () => {
  it('answers the login as in 2.x and has no session routes', async () => {
    const server = await startExtraServer({})
    try {
      const response = await request('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: adminCredentials.user, password: adminCredentials.password }) }, server.baseUrl)
      const answer = await response.json() as Record<string, unknown>
      expect(Object.keys(answer).sort()).toEqual(['authToken', 'expirationDate', 'userProfile'])
      expect(response.headers.get('set-cookie')).toBeNull()
      expect((await request('/auth/refresh-token', { method: 'POST' }, server.baseUrl)).status).toBe(404)
    }
    finally {
      await server.close()
    }
  })
})
