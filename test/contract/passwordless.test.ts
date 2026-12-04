import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AuthMail } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, request, startExtraServer } from './setup/target'

// 3.0.0 (plan 12 phase 25): passwordless login (AUTH_PASSWORDLESS) by magic link or 6-digit code; one token for both, attempts limited,
// a code of another user is refused

const suffix = randomBytes(3).toString('hex')

describe.runIf(isInProcess())('passwordless login', () => {
  let server: ExtraServer
  let admin: string
  const mails: AuthMail[] = []
  const users = { ada: `ada_pl_${suffix}@example.org`, bob: `bob_pl_${suffix}@example.org` }
  const post = (path: string, body: unknown) => request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, server.baseUrl)
  const settle = () => new Promise(resolve => setTimeout(resolve, 50))
  /** A new mail for the address (the limit of one mail per minute is reset by removing the earlier tokens). */
  const mailFor = async (email: string): Promise<AuthMail> => {
    await server.core.context.database.db().collection('mc_auth_tokens').deleteMany({ email })
    const before = mails.length
    expect((await post('/auth/passwordless/request', { email })).status).toBe(202)
    await settle()
    return mails.slice(before).find(mail => mail.to === email)!
  }

  beforeAll(async () => {
    server = await startExtraServer({ AUTH_PASSWORDLESS: true, AUTH_APP_URL: 'https://app.example.org' })
    server.core.events.on('auth:mail', (mail) => {
      mails.push(mail)
    })
    admin = await loginToken(adminCredentials, server.baseUrl)
    for (const email of Object.values(users)) {
      expect((await request('/admin/users', { method: 'PUT', headers: { ...bearer(admin), 'content-type': 'application/json' }, body: JSON.stringify({ userId: email, password: randomBytes(12).toString('hex'), roles: [], email }) }, server.baseUrl)).status).toBe(200)
    }
  })
  afterAll(async () => {
    for (const email of Object.values(users)) {
      await request(`/admin/users/${email}`, { method: 'DELETE', headers: bearer(admin) }, server.baseUrl)
    }
    await server?.close()
  })

  it('logs in by link; the link works once and the address counts as verified', async () => {
    const mail = await mailFor(users.ada)
    expect(mail).toMatchObject({ kind: 'magic', to: users.ada })
    expect(mail.code).toMatch(/^\d{6}$/)
    expect(mail.url).toBe(`https://app.example.org/login-link?token=${encodeURIComponent(mail.token)}`)
    const login = await post('/auth/passwordless/login', { token: mail.token })
    expect(login.status).toBe(200)
    const answer = await login.json() as { authToken: string, userProfile: { user: string, emailVerified: boolean } }
    expect(answer.userProfile).toMatchObject({ user: users.ada, emailVerified: true })
    expect((await request('/auth/profile', { headers: bearer(answer.authToken) }, server.baseUrl)).status).toBe(200)
    expect((await post('/auth/passwordless/login', { token: mail.token })).status).toBe(400)
    // the code of the same mail ended with the link
    expect((await post('/auth/passwordless/login', { email: users.ada, code: mail.code })).status).toBe(400)
  })

  it('logs in by code; another user\'s code is refused, five wrong codes end it', async () => {
    const adaMail = await mailFor(users.ada)
    const bobMail = await mailFor(users.bob)
    expect((await post('/auth/passwordless/login', { email: users.bob, code: adaMail.code })).status).toBe(400)
    expect((await post('/auth/passwordless/login', { email: users.bob, code: bobMail.code })).status).toBe(200)
    const again = await mailFor(users.ada)
    const wrong = again.code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i++) {
      expect((await post('/auth/passwordless/login', { email: users.ada, code: wrong })).status).toBe(400)
    }
    // the right code is too late now
    expect((await post('/auth/passwordless/login', { email: users.ada, code: again.code })).status).toBe(400)
  })

  it('answers the same for an unknown address and sends nothing', async () => {
    const before = mails.length
    expect((await post('/auth/passwordless/request', { email: `nobody_${suffix}@example.org` })).status).toBe(202)
    await settle()
    expect(mails.length).toBe(before)
    expect((await post('/auth/passwordless/login', { email: users.ada })).status).toBe(400)
  })
})
