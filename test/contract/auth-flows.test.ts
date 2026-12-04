import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AuthMail } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, request, startExtraServer } from './setup/target'

// 3.0.0 (plan 12 phase 24): self-registration, e-mail verification and password reset with a captured mail listener; answers that do not
// tell whether an address exists; single-use, expiring tokens; the unverified-address login policy

const suffix = randomBytes(3).toString('hex')
const address = (name: string) => `${name}_${suffix}@example.org`

async function started(config: Record<string, unknown>): Promise<{ server: ExtraServer, mails: AuthMail[] }> {
  const server = await startExtraServer({ AUTH_APP_URL: 'https://app.example.org', ...config })
  const mails: AuthMail[] = []
  server.core.events.on('auth:mail', (mail) => {
    mails.push(mail)
  })
  return { server, mails }
}

const post = (server: ExtraServer, path: string, body: unknown, headers: Record<string, string> = {}) =>
  request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }, server.baseUrl)
const login = (server: ExtraServer, userId: string, password: string) => post(server, '/auth/login', { userId, password })
const settle = () => new Promise(resolve => setTimeout(resolve, 50))

describe.runIf(isInProcess())('open registration, verification and password reset', () => {
  let server: ExtraServer
  let mails: AuthMail[]
  let admin: string

  beforeAll(async () => {
    ({ server, mails } = await started({ AUTH_REGISTRATION: 'open', AUTH_PASSWORD_RESET: true, AUTH_REQUIRE_VERIFIED_EMAIL: true, AUTH_REGISTRATION_ROLES: ['readers'] }))
    admin = await loginToken(adminCredentials, server.baseUrl)
  })
  afterAll(async () => {
    const users = await server.core.context.database.db().collection('mc_users').find({ email: { $regex: suffix } }).toArray()
    for (const user of users) {
      await request(`/admin/users/${String(user.userId)}`, { method: 'DELETE', headers: bearer(admin) }, server.baseUrl)
    }
    await server?.close()
  })

  it('announces the auth flows that are on as features of the capabilities (3.1.0)', async () => {
    const capabilities = await (await request('/system/capabilities', { headers: bearer(admin) }, server.baseUrl)).json() as { features: string[] }
    expect(capabilities.features).toEqual(expect.arrayContaining(['authRegistration:open', 'authPasswordReset', 'authRequireVerifiedEmail']))
    expect(capabilities.features).not.toContain('authPasswordless')
    expect(capabilities.features).not.toContain('authRegistration:invite')
  })

  it('registers with a verification mail; the address must be verified before the login', async () => {
    const email = address('ada')
    const registered = await post(server, '/auth/register', { email: email.toUpperCase(), password: 'ada-password-1', displayName: 'Ada' })
    expect(registered.status).toBe(202)
    await settle()
    const mail = mails.find(item => item.to === email)!
    expect(mail).toMatchObject({ kind: 'verify', user: { userId: email, displayName: 'Ada' } })
    expect(mail.url).toBe(`https://app.example.org/verify-email?token=${encodeURIComponent(mail.token)}`)
    const refused = await login(server, email, 'ada-password-1')
    expect(refused.status).toBe(403)
    expect((await refused.json() as { code: number }).code).toBe(4035)
    expect((await post(server, '/auth/verify-email', { token: mail.token })).status).toBe(200)
    // single use
    const again = await post(server, '/auth/verify-email', { token: mail.token })
    expect(again.status).toBe(400)
    expect((await again.json() as { code: number }).code).toBe(4403)
    const answer = await (await login(server, email, 'ada-password-1')).json() as { userProfile: { roles: string[], email: string, emailVerified: boolean } }
    expect(answer.userProfile).toMatchObject({ roles: ['readers'], email, emailVerified: true })
  })

  it('answers the same for a known and an unknown address, and sends nothing for a known one', async () => {
    const email = address('ada')
    const before = mails.length
    const known = await post(server, '/auth/register', { email, password: 'another-password' })
    const unknown = await post(server, '/auth/register', { email: address('nobody'), password: 'another-password' })
    expect([known.status, unknown.status]).toEqual([202, 202])
    expect(await known.text()).toBe(await unknown.text())
    await settle()
    expect(mails.slice(before).map(mail => mail.to)).toEqual([address('nobody')])
    // too short
    expect((await post(server, '/auth/register', { email: address('short'), password: 'x' })).status).toBe(400)
    // a reset of an unknown address answers like one of a known address
    const resetKnown = await post(server, '/auth/request-password-reset', { email })
    const resetUnknown = await post(server, '/auth/request-password-reset', { email: address('unknown') })
    expect([resetKnown.status, resetUnknown.status]).toEqual([202, 202])
  })

  it('resets the password with a single-use link; old tokens end', async () => {
    const email = address('ada')
    const token = (await (await login(server, email, 'ada-password-1')).json() as { authToken: string }).authToken
    await post(server, '/auth/request-password-reset', { email })
    await settle()
    const mail = mails.filter(item => item.kind === 'reset' && item.to === email).at(-1)!
    expect(mail.url).toContain('/reset-password?token=')
    expect((await post(server, '/auth/reset-password', { token: mail.token, password: 'short' })).status).toBe(400)
    expect((await post(server, '/auth/reset-password', { token: mail.token, password: 'new-password-2' })).status).toBe(200)
    expect((await post(server, '/auth/reset-password', { token: mail.token, password: 'new-password-3' })).status).toBe(400)
    expect((await request('/auth/profile', { headers: bearer(token) }, server.baseUrl)).status).toBe(401)
    expect((await login(server, email, 'ada-password-1')).status).toBe(401)
    expect((await login(server, email, 'new-password-2')).status).toBe(200)
  })

  it('sends at most one mail of a kind per address and minute (mail bombing)', async () => {
    const email = address('bombed')
    await post(server, '/auth/register', { email, password: 'bombed-password' })
    await settle()
    const before = mails.filter(item => item.to === email).length
    for (let i = 0; i < 5; i++) {
      expect((await post(server, '/auth/request-verification', { email })).status).toBe(202)
    }
    await settle()
    expect(mails.filter(item => item.to === email).length).toBe(before)
  })

  it('refuses an expired token', async () => {
    const email = address('ada')
    await post(server, '/auth/request-password-reset', { email })
    await settle()
    const mail = mails.filter(item => item.kind === 'reset' && item.to === email).at(-1)!
    await server.core.context.database.db().collection('mc_auth_tokens').updateMany({ email }, { $set: { expiresAt: new Date(Date.now() - 1000) } })
    expect((await post(server, '/auth/reset-password', { token: mail.token, password: 'new-password-4' })).status).toBe(400)
  })
})

describe.runIf(isInProcess())('registration by invitation', () => {
  it('registers only with the token of an invitation for the same address, with its roles, verified', async () => {
    const { server, mails } = await started({ AUTH_REGISTRATION: 'invite' })
    try {
      const admin = await loginToken(adminCredentials, server.baseUrl)
      const email = address('invited')
      expect((await post(server, '/auth/register', { email, password: 'invited-password' })).status).toBe(400)
      expect((await post(server, '/auth/invite', { email, roles: ['editors'] })).status).toBe(401)
      expect((await post(server, '/auth/invite', { email, roles: ['editors'] }, bearer(admin))).status).toBe(200)
      await settle()
      const mail = mails.find(item => item.kind === 'invite')!
      expect(mail.url).toContain('/register?token=')
      expect((await post(server, '/auth/register', { email: address('other'), password: 'invited-password', inviteToken: mail.token })).status).toBe(400)
      // the token was used by the attempt for another address: a new invitation
      await post(server, '/auth/invite', { email, roles: ['editors'] }, bearer(admin))
      await settle()
      const second = mails.filter(item => item.kind === 'invite').at(-1)!
      expect((await post(server, '/auth/register', { email, password: 'invited-password', inviteToken: second.token })).status).toBe(202)
      const answer = await (await login(server, email, 'invited-password')).json() as { userProfile: { roles: string[], emailVerified: boolean } }
      expect(answer.userProfile).toMatchObject({ roles: ['editors'], emailVerified: true })
      await request(`/admin/users/${email}`, { method: 'DELETE', headers: bearer(admin) }, server.baseUrl)
    }
    finally {
      await server.close()
    }
  })

  it('has no flow routes when they are off', async () => {
    const server = await startExtraServer({})
    try {
      expect((await post(server, '/auth/register', { email: address('x'), password: 'xxxxxxxxxx' })).status).toBe(404)
      expect((await post(server, '/auth/request-password-reset', { email: address('x') })).status).toBe(404)
    }
    finally {
      await server.close()
    }
  })
})
