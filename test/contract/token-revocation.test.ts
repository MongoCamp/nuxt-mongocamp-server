import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { apis, bearer, loginToken, request } from './setup/target'

// ported from mongocamp-server `tests/TokenRevocationSuite.scala`

let adminToken: string

beforeAll(async () => {
  adminToken = await loginToken()
})

async function withUser(body: (user: { user: string, password: string }) => Promise<void>) {
  const user = { user: `tokenRevocationUser_${randomBytes(3).toString('hex')}`, password: 'password-1' }
  await apis({ accessToken: adminToken }).adminApi.addUser({ userInformation: { userId: user.user, password: user.password, roles: ['test'] } })
  try {
    await body(user)
  }
  finally {
    // the user may be deleted by the test already (a second delete is 404 since 2.0.0)
    await request(`/admin/users/${user.user}`, { method: 'DELETE', headers: bearer(adminToken) })
  }
}

const authenticatedStatus = async (token: string) => (await request('/auth/authenticated', { headers: bearer(token) })).status

describe('token revocation', () => {
  it('changing the own password revokes the other tokens and keeps the token of the call', async () => {
    await withUser(async (user) => {
      const current = await loginToken(user)
      const other = await loginToken(user)
      expect(await authenticatedStatus(other)).toBe(200)
      const updated = await apis({ accessToken: current }).authApi.updatePassword({ passwordUpdateRequest: { password: 'password-2' } })
      expect(updated.value).toBe(true)
      expect(await authenticatedStatus(current)).toBe(200)
      expect(await authenticatedStatus(other)).toBe(401)
    })
  })

  it('an admin changing the password revokes all tokens of the user', async () => {
    await withUser(async (user) => {
      const first = await loginToken(user)
      const second = await loginToken(user)
      await apis({ accessToken: adminToken }).adminApi.updatePasswordForUser({ userId: user.user, passwordUpdateRequest: { password: 'password-2' } })
      expect(await authenticatedStatus(first)).toBe(401)
      expect(await authenticatedStatus(second)).toBe(401)
      expect(await authenticatedStatus(await loginToken({ user: user.user, password: 'password-2' }))).toBe(200)
    })
  })

  it('deleting a user revokes the tokens of the user', async () => {
    await withUser(async (user) => {
      const token = await loginToken(user)
      expect((await apis({ accessToken: adminToken }).adminApi.deleteUser({ userId: user.user })).value).toBe(true)
      expect(await authenticatedStatus(token)).toBe(401)
    })
  })

  it('changed roles apply to the existing tokens right away', async () => {
    await withUser(async (user) => {
      const token = await loginToken(user)
      expect((await request('/admin/users', { headers: bearer(token) })).status).not.toBe(200)
      await apis({ accessToken: adminToken }).adminApi.updateRolesForUser({ userId: user.user, requestBody: ['adminRole'] })
      expect((await request('/admin/users', { headers: bearer(token) })).status).toBe(200)
    })
  })
})
