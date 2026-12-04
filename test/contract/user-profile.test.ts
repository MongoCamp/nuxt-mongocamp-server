import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, request, startExtraServer } from './setup/target'
import { startStaticServer } from './setup/static-server'

// 3.0.0 (plan 12 phase 22): optional user fields (email, emailVerified, displayName, disabled, lastLoginAt); users without them work as
// in 2.x, a disabled user can neither log in nor use a token, Basic auth or an api key

describe.runIf(isInProcess())('optional user fields', () => {
  const suffix = randomBytes(3).toString('hex')
  const ada = `ada_${suffix}`
  const bob = `bob_${suffix}`
  let server: ExtraServer
  let admin: string
  const call = (token: string, method: string, path: string, body?: unknown) => request(path, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }, server.baseUrl)

  beforeAll(async () => {
    server = await startExtraServer({})
    admin = await loginToken(adminCredentials, server.baseUrl)
  })
  afterAll(async () => {
    for (const userId of [ada, bob]) {
      await call(admin, 'DELETE', `/admin/users/${userId}`).catch(() => undefined)
    }
    await server?.close()
  })

  it('creates users with and without the fields; e-mail addresses are unique and lower case', async () => {
    const created = await call(admin, 'PUT', '/admin/users', { userId: ada, password: 'ada-password', roles: [], email: ' Ada@Example.org ', displayName: 'Ada' })
    expect(created.status, await created.clone().text()).toBe(200)
    expect(await created.json()).toMatchObject({ user: ada, email: 'ada@example.org', displayName: 'Ada' })
    // a user as in 2.x
    const plain = await call(admin, 'PUT', '/admin/users', { userId: bob, password: 'bob-password', roles: [] })
    const profile = await plain.json() as Record<string, unknown>
    expect(profile).not.toHaveProperty('email')
    expect(profile).not.toHaveProperty('disabled')
    expect((await call(admin, 'PATCH', `/admin/users/${bob}`, { email: 'ADA@example.org' })).status).toBe(409)
    expect((await call(admin, 'PATCH', `/admin/users/${bob}`, { email: 'no address' })).status).toBe(400)
    expect((await call(admin, 'PATCH', `/admin/users/${bob}`, { roles: ['x'] })).status).toBe(400)
    expect(await (await call(admin, 'PATCH', `/admin/users/${bob}`, { email: 'bob@example.org', emailVerified: true })).json()).toMatchObject({ email: 'bob@example.org', emailVerified: true })
    const removed = await (await call(admin, 'PATCH', `/admin/users/${bob}`, { email: null })).json() as Record<string, unknown>
    expect(removed).not.toHaveProperty('email')
    expect(removed).toMatchObject({ emailVerified: true })
  })

  it('records the last login', async () => {
    await loginToken({ user: ada, password: 'ada-password' }, server.baseUrl)
    const profile = await (await call(admin, 'GET', `/admin/users/${ada}`)).json() as { lastLoginAt?: string }
    expect(Date.now() - new Date(profile.lastLoginAt!).getTime()).toBeLessThan(60_000)
  })

  it('lets a user change its own displayName, nothing else (3.1.0)', async () => {
    const token = await loginToken({ user: ada, password: 'ada-password' }, server.baseUrl)
    const changed = await call(token, 'PATCH', '/auth/profile', { displayName: 'Ada L.' })
    expect(changed.status, await changed.clone().text()).toBe(200)
    expect(await changed.json()).toMatchObject({ user: ada, displayName: 'Ada L.', email: 'ada@example.org' })
    expect(await (await call(token, 'GET', '/auth/profile')).json()).toMatchObject({ displayName: 'Ada L.' })
    for (const body of [{ email: 'other@example.org' }, { disabled: true }, { roles: ['adminRole'] }, { displayName: 'x', emailVerified: true }]) {
      expect((await call(token, 'PATCH', '/auth/profile', body)).status).toBe(400)
    }
    const removed = await (await call(token, 'PATCH', '/auth/profile', { displayName: null })).json() as Record<string, unknown>
    expect(removed).not.toHaveProperty('displayName')
    expect((await call(token, 'PATCH', '/auth/profile', { displayName: 'Ada' })).status).toBe(200)
  })

  it('blocks a disabled user: login, its tokens, Basic auth and its api key', async () => {
    const token = await loginToken({ user: ada, password: 'ada-password' }, server.baseUrl)
    const apiKey = (await (await call(admin, 'PATCH', `/admin/users/${ada}/apikey`)).json() as { value: string }).value
    expect((await request('/auth/profile', { headers: bearer(token) }, server.baseUrl)).status).toBe(200)
    expect(await (await call(admin, 'PATCH', `/admin/users/${ada}`, { disabled: true })).json()).toMatchObject({ disabled: true })
    const login = await request('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: ada, password: 'ada-password' }) }, server.baseUrl)
    expect(login.status).toBe(401)
    expect((await login.json() as { code: number }).code).toBe(4013)
    expect((await request('/auth/profile', { headers: bearer(token) }, server.baseUrl)).status).toBe(401)
    expect((await request('/auth/profile', { headers: { authorization: `Basic ${btoa(`${ada}:ada-password`)}` } }, server.baseUrl)).status).toBe(401)
    expect((await request('/auth/profile', { headers: { 'x-auth-apikey': apiKey } }, server.baseUrl)).status).toBe(401)
    // enabled again
    await call(admin, 'PATCH', `/admin/users/${ada}`, { disabled: false })
    expect((await request('/auth/profile', { headers: { 'x-auth-apikey': apiKey } }, server.baseUrl)).status).toBe(200)
  })
})

describe.runIf(isInProcess())('optional user fields of the static handler', () => {
  it('reads them from AUTH_USERS', async () => {
    const server = await startStaticServer('static_profile', {
      AUTH_USERS: JSON.stringify([{ userId: 'admin', password: 'static-admin', roles: ['admin'] }, { userId: 'carl', password: 'carl-password', roles: [], email: 'carl@example.org', disabled: true }]),
    })
    try {
      const admin = await server.token('admin')
      expect(await (await server.call(admin, 'GET', '/admin/users/carl')).json()).toMatchObject({ email: 'carl@example.org', disabled: true })
      const login = await request('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'carl', password: 'carl-password' }) }, server.baseUrl)
      expect(login.status).toBe(401)
    }
    finally {
      await server.close()
    }
  })
})
