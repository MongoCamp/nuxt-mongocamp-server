import { randomBytes } from 'node:crypto'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { encryptPassword } from './setup/seed'
import { apis, bearer, isInProcess, loginToken, request, startExtraServer, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/AuthSuite.scala`

const adminGrants = [
  { name: '*', read: true, write: true, administrate: true, grantType: 'BUCKET' },
  { name: '*', read: true, write: true, administrate: true, grantType: 'COLLECTION' },
]

function payloadOf(token: string): string {
  return Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')
}

/** A user of its own per test file, so the shared users are never changed while other files run. */
const ownUser = { user: `authSuite_${randomBytes(3).toString('hex')}`, password: 'auth-suite-password' }
let adminToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  await apis({ accessToken: adminToken }).adminApi.addUser({ userInformation: { userId: ownUser.user, password: ownUser.password, roles: ['adminRole'] } })
})

afterAll(async () => {
  await apis({ accessToken: adminToken }).adminApi.deleteUser({ userId: ownUser.user })
})

describe('auth', () => {
  it('logs a user in and out', async () => {
    const login = await apis().authApi.login({ login: { userId: target().admin.user, password: target().admin.password } })
    expect(login.expirationDate.getTime()).toBeGreaterThan(Date.now())
    expect(login.userProfile.user).toBe('admin')
    expect(login.userProfile.grants).toEqual(adminGrants)
    const logout = await apis({ accessToken: login.authToken }).authApi.logout()
    expect(logout.value).toBe(true)
    expect((await request('/auth/authenticated', { headers: bearer(login.authToken) })).status).toBe(401)
  })

  it('logs a user out by delete', async () => {
    const token = await loginToken()
    expect((await apis({ accessToken: token }).authApi.logoutByDelete()).value).toBe(true)
    expect((await request('/auth/authenticated', { headers: bearer(token) })).status).toBe(401)
  })

  it('checks that the admin and a user are authenticated', async () => {
    expect((await apis({ accessToken: adminToken }).authApi.isAuthenticated()).value).toBe(true)
    expect((await apis({ accessToken: await loginToken(target().testUser) }).authApi.isAuthenticated()).value).toBe(true)
  })

  it('answers 401 "user or password does not exists" for a wrong password', async () => {
    const response = await request('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'admin', password: 'wrong' }),
    })
    expect(response.status).toBe(401)
    expect(response.headers.get('x-error-message')).toBe('user or password does not exists')
  })

  it('answers 401 "user not authorized" with code 4011 without or with an invalid token', async () => {
    for (const headers of [{}, bearer('not.a.token')]) {
      const response = await request('/auth/profile', { headers })
      expect(response.status).toBe(401)
      expect(response.headers.get('x-error-code')).toBe('4011')
      expect(response.headers.get('x-error-message')).toBe('user not authorized')
    }
  })

  it('refuses a login body that does not fit with 400 / 4001', async () => {
    const response = await request('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"userId": 5}' })
    expect(response.status).toBe(400)
    expect(response.headers.get('x-error-code')).toBe('4001')
  })

  it('refreshes a token', async () => {
    const token = await loginToken()
    const refresh = await apis({ accessToken: token }).authApi.refreshToken()
    expect(refresh.authToken).not.toBe(token)
    expect(refresh.expirationDate.getTime()).toBeGreaterThan(Date.now())
    expect(refresh.userProfile.user).toBe('admin')
    expect(refresh.userProfile.grants).toEqual(adminGrants)
    // the old token stays valid in the grace period (60 seconds by default)
    expect((await request('/auth/authenticated', { headers: bearer(token) })).status).toBe(200)
  })

  it('a refresh with an api key does not revoke a token', async () => {
    const token = await loginToken(ownUser)
    const apiKey = (await apis({ accessToken: token }).authApi.generateNewApiKey()).value
    const refresh = await apis({ apiKey }).authApi.refreshToken()
    expect(refresh.userProfile.user).toBe(ownUser.user)
    expect((await request('/auth/authenticated', { headers: bearer(token) })).status).toBe(200)
  })

  it('updates the api key, which logs in through X-AUTH-APIKEY', async () => {
    const token = await loginToken(ownUser)
    const apiKey = (await apis({ accessToken: token }).authApi.generateNewApiKey()).value
    expect(apiKey).toMatch(/^[A-Z0-9]{32}$/i)
    const profile = await apis({ accessToken: token }).authApi.userProfile()
    expect(profile.apiKey).toBe(apiKey)
    expect((await apis({ apiKey }).authApi.userProfile()).user).toBe(ownUser.user)
    const invalid = await request('/auth/profile', { headers: { 'X-AUTH-APIKEY': 'not-a-key' } })
    expect(invalid.status).toBe(401)
    expect(invalid.headers.get('x-error-message')).toBe('apiKey not valid')
  })

  it('logs in with basic auth', async () => {
    const basic = `Basic ${Buffer.from(`${ownUser.user}:${ownUser.password}`).toString('base64')}`
    const response = await request('/auth/profile', { headers: { Authorization: basic } })
    expect(response.status).toBe(200)
    expect((await response.json() as { user: string }).user).toBe(ownUser.user)
    const wrong = await request('/auth/profile', { headers: { Authorization: `Basic ${Buffer.from(`${ownUser.user}:wrong`).toString('base64')}` } })
    expect(wrong.status).toBe(401)
  })

  it('token claims do not contain the api key, roles or grants', async () => {
    const token = await loginToken(ownUser)
    const apiKey = (await apis({ accessToken: token }).authApi.generateNewApiKey()).value
    const login = await apis().authApi.login({ login: { userId: ownUser.user, password: ownUser.password } })
    const refresh = await apis({ accessToken: login.authToken }).authApi.refreshToken()
    // the owner of the token still gets the api key in the response, only the token itself must not carry it
    expect(login.userProfile.apiKey).toBe(apiKey)
    for (const authToken of [login.authToken, refresh.authToken]) {
      const payload = payloadOf(authToken)
      expect(payload).not.toContain('apiKey')
      expect(payload).not.toContain(apiKey)
      expect(payload).toContain(`"user":"${ownUser.user}"`)
      expect(payload).toContain('"isAdmin":true')
      expect(payload).not.toContain('grants')
      expect(payload).not.toContain('roles')
    }
  })

  it('tokens of the same user in the same second are different', async () => {
    const tokens = await Promise.all([1, 2, 3, 4, 5].map(() => loginToken()))
    expect(new Set(tokens).size).toBe(tokens.length)
  })

  it('updates the own password', async () => {
    const token = await loginToken(ownUser)
    expect((await apis({ accessToken: token }).authApi.updatePassword({ passwordUpdateRequest: { password: 'changed-password' } })).value).toBe(true)
    expect((await apis().authApi.login({ login: { userId: ownUser.user, password: 'changed-password' } })).userProfile.user).toBe(ownUser.user)
    await apis({ accessToken: token }).authApi.updatePassword({ passwordUpdateRequest: { password: ownUser.password } })
  })

  it('resolves the permissions of an admin for every collection', async () => {
    const permissions = await apis({ accessToken: adminToken }).authApi.userPermissions()
    expect(permissions.length).toBeGreaterThan(0)
    expect(permissions.every(p => p.read && p.write && p.administrate)).toBe(true)
    const single = await apis({ accessToken: adminToken }).authApi.userPermissions({ collection: 'does_not_exist' })
    expect(single.map(p => [p.name, p.read, p.write, p.administrate])).toEqual([['does_not_exist', true, true, true]])
  })

  it('resolves the permissions of a user by the grants, ignoring the case of the name', async () => {
    const api = apis({ accessToken: await loginToken(target().testUser) }).authApi
    expect((await api.userPermissions({ collection: 'ACCOUNTS' })).map(p => [p.read, p.write, p.administrate])).toEqual([[true, true, false]])
    expect((await api.userPermissions({ collection: 'other' })).map(p => [p.read, p.write, p.administrate])).toEqual([[false, false, false]])
    const all = await api.userPermissions()
    expect(all.every(p => p.read || p.write || p.administrate)).toBe(true)
    expect(all.some(p => p.name === 'other')).toBe(false)
  })

  it('permissions need a login', async () => {
    expect((await request('/auth/permissions', { headers: bearer('invalid') })).status).toBe(401)
  })
})

describe.runIf(isInProcess())('refresh grace period (AUTH_REFRESH_GRACE_DURATION)', () => {
  it('a refreshed token is invalid after the grace period, a second refresh inside it works', async () => {
    const server = await startExtraServer({ AUTH_REFRESH_GRACE_DURATION: '1s' })
    try {
      const authenticated = (token: string) => request('/auth/authenticated', { headers: bearer(token) }, server.baseUrl).then(response => response.status)
      const token = await loginToken(target().admin, server.baseUrl)
      const first = await apis({ accessToken: token }, server.baseUrl).authApi.refreshToken()
      const second = await apis({ accessToken: token }, server.baseUrl).authApi.refreshToken()
      expect(first.authToken).not.toBe(second.authToken)
      expect(await authenticated(token)).toBe(200)
      await new Promise(resolve => setTimeout(resolve, 1500))
      expect(await authenticated(token)).toBe(401)
      expect(await authenticated(first.authToken)).toBe(200)
      expect(await authenticated(second.authToken)).toBe(200)
    }
    finally {
      await server.close()
    }
  })
})

describe.runIf(isInProcess())('token cache in the database', () => {
  it('holds the hash of a token, not the token, and is shared with other instances', async () => {
    const client = new MongoClient(target().mongoUrl!)
    try {
      const tokens = client.db(target().database).collection('mc_token_cache')
      const token = await loginToken()
      expect(await tokens.findOne({ token })).toBeNull()
      const { createHash } = await import('node:crypto')
      const entry = await tokens.findOne({ token: createHash('sha256').update(token).digest('hex') })
      expect(entry?.userId).toBe('admin')
      expect(entry?.validTo).toBeInstanceOf(Date)

      // another instance knows the token through the database
      const server = await startExtraServer({})
      try {
        expect((await request('/auth/authenticated', { headers: bearer(token) }, server.baseUrl)).status).toBe(200)
      }
      finally {
        await server.close()
      }
    }
    finally {
      await client.close()
    }
  })

  it('an entry written before the tokens were hashed is valid until logout', async () => {
    const client = new MongoClient(target().mongoUrl!)
    try {
      const tokens = client.db(target().database).collection('mc_token_cache')
      const legacyToken = `legacy-${randomBytes(8).toString('hex')}`
      await tokens.insertOne({ token: legacyToken, userId: 'admin', validTo: new Date(Date.now() + 3_600_000) })
      expect((await request('/auth/authenticated', { headers: bearer(legacyToken) })).status).toBe(200)
      await apis({ accessToken: legacyToken }).authApi.logout()
      expect((await request('/auth/authenticated', { headers: bearer(legacyToken) })).status).toBe(401)
      expect(await tokens.findOne({ token: legacyToken })).toBeNull()
    }
    finally {
      await client.close()
    }
  })
})

describe.runIf(isInProcess())('password hashes of the Scala server (2.0.0)', () => {
  const userId = `legacyHash_${randomBytes(3).toString('hex')}`
  const users = () => withDatabase(db => db.collection('mc_users').findOne({ userId }))

  beforeAll(async () => {
    await withDatabase(db => db.collection('mc_users').insertOne({ userId, password: encryptPassword('legacy-secret'), apiKey: null, roles: ['test'] }))
  })

  afterAll(async () => {
    await withDatabase(db => db.collection('mc_users').deleteOne({ userId }))
  })

  it('logs in with the old hash, stores a salted hash and logs in with it again', async () => {
    await loginToken({ user: userId, password: 'legacy-secret' })
    const upgraded = String((await users())?.password)
    expect(upgraded).toMatch(/^scrypt\$16384\$8\$1\$/)
    await loginToken({ user: userId, password: 'legacy-secret' })
    const basic = await request('/auth/authenticated', { headers: { authorization: `Basic ${Buffer.from(`${userId}:legacy-secret`).toString('base64')}` } })
    expect(basic.status).toBe(200)
    const wrong = await request('/auth/authenticated', { headers: { authorization: `Basic ${Buffer.from(`${userId}:wrong`).toString('base64')}` } })
    expect(wrong.status).toBe(401)
    expect(String((await users())?.password)).toBe(upgraded)
  })
})
