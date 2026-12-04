import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AuthMail } from '@sfxcode/mongocamp-server-core'
import { createMongocampClient } from '../../packages/client/src'
import { MongocampRequestError } from '../../src/runtime/utils/requestError'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { isInProcess, startExtraServer } from './setup/target'

// 3.0.0 (plan 12 phase 28): the auth flows through the client — register → verify → login, reset, login link, sessions — with the
// standalone client (the module composable uses the same implementation, src/runtime/utils/authFlows.ts)

describe.runIf(isInProcess())('auth flows of the client', () => {
  const email = `flow_${randomBytes(3).toString('hex')}@example.org`
  let server: ExtraServer
  const mails: AuthMail[] = []
  const settle = () => new Promise(resolve => setTimeout(resolve, 50))
  const lastMail = (kind: AuthMail['kind']) => mails.filter(mail => mail.kind === kind && mail.to === email).at(-1)!
  const resetMailLimit = () => server.core.context.database.db().collection('mc_auth_tokens').deleteMany({ email })

  beforeAll(async () => {
    server = await startExtraServer({ AUTH_REGISTRATION: 'open', AUTH_PASSWORD_RESET: true, AUTH_PASSWORDLESS: true, AUTH_SESSIONS: true, AUTH_REQUIRE_VERIFIED_EMAIL: true })
    server.core.events.on('auth:mail', (mail) => {
      mails.push(mail)
    })
  })
  afterAll(async () => {
    const admin = createMongocampClient({ url: server.baseUrl })
    await admin.login(adminCredentials.user, adminCredentials.password)
    await admin.apis.adminApi.deleteUser({ userId: email }).catch(() => undefined)
    await server?.close()
  })

  it('registers, verifies the address and logs in', async () => {
    const client = createMongocampClient({ url: server.baseUrl })
    await client.auth.register({ email, password: 'flow-password-1', displayName: 'Flow' })
    await settle()
    await expect(client.login(email, 'flow-password-1')).rejects.toBeInstanceOf(MongocampRequestError)
    await client.auth.verifyEmail(lastMail('verify').token)
    const result = await client.login(email, 'flow-password-1')
    expect(result.userProfile).toMatchObject({ email, emailVerified: true, displayName: 'Flow' })
    const error = await client.auth.verifyEmail(lastMail('verify').token).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ status: 400, code: 4403 })
  })

  it('resets the password', async () => {
    const client = createMongocampClient({ url: server.baseUrl })
    await resetMailLimit()
    await client.auth.requestPasswordReset(email)
    await settle()
    await client.auth.resetPassword(lastMail('reset').token, 'flow-password-2')
    await expect(client.login(email, 'flow-password-1')).rejects.toMatchObject({ status: 401 })
    expect((await client.login(email, 'flow-password-2')).authToken).toBeDefined()
  })

  it('logs in with a code, lists and ends the sessions', async () => {
    const first = createMongocampClient({ url: server.baseUrl })
    await first.login(email, 'flow-password-2')
    const client = createMongocampClient({ url: server.baseUrl })
    await resetMailLimit()
    await client.auth.requestLoginLink(email)
    await settle()
    const mail = lastMail('magic')
    const result = await client.auth.loginWithLink({ email, code: mail.code! })
    expect(result.sessionId).toBeDefined()
    // the client is logged in with the token of the link
    const sessions = await client.auth.sessions()
    expect(sessions.length).toBeGreaterThanOrEqual(2)
    expect(sessions.find(session => session.current)?.id).toBe(result.sessionId)
    const other = sessions.find(session => !session.current)!
    await client.auth.revokeSession(other.id)
    await expect(first.auth.sessions()).rejects.toMatchObject({ status: 401 })
    await client.auth.revokeAllSessions()
    await expect(client.auth.sessions()).rejects.toMatchObject({ status: 401 })
  })
})
