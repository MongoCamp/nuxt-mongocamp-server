import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { apis, bearer, loginToken, request, target } from './setup/target'

// ported from mongocamp-server `tests/AdminSuite.scala` (with names of its own, the files of the suite run in parallel)

const suffix = randomBytes(3).toString('hex')
const userId = `myTestUser_${suffix}`
const roleName = `unitTestRole_${suffix}`

let adminToken: string
let userToken: string

const admin = () => apis({ accessToken: adminToken }).adminApi

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

describe('admin routes as admin', () => {
  it('lists users', async () => {
    const users = await admin().listUsers()
    expect(users.some(user => user.user === 'admin')).toBe(true)
    const response = await request('/admin/users?rowsPerPage=1&page=1', { headers: bearer(adminToken) })
    expect(response.headers.get('x-pagination-rows-per-page')).toBe('1')
    expect(Number(response.headers.get('x-pagination-count-rows'))).toBeGreaterThanOrEqual(2)
  })

  it('filters users by a part of the id, ignoring the case', async () => {
    const users = await admin().listUsers({ filter: 'ADMI' })
    expect(users.map(user => user.user)).toContain('admin')
    expect(users.map(user => user.user)).not.toContain(target().testUser.user)
  })

  it('adds a user', async () => {
    const user = await admin().addUser({ userInformation: { userId, password: 'password', roles: ['test'] } })
    expect(user.user).toBe(userId)
    expect(user.roles).toEqual(['test'])
    const login = await apis().authApi.login({ login: { userId, password: 'password' } })
    expect(login.userProfile.user).toBe(userId)
  })

  it('refuses an existing user', async () => {
    const response = await request('/admin/users', {
      method: 'PUT',
      headers: { ...bearer(adminToken), 'content-type': 'application/json' },
      body: JSON.stringify({ userId, password: 'password', roles: [] }),
    })
    expect(response.status).toBe(400)
    expect(response.headers.get('x-error-message')).toBe('User already exists.')
  })

  it('refuses a user without name with 412', async () => {
    const response = await request('/admin/users', {
      method: 'PUT',
      headers: { ...bearer(adminToken), 'content-type': 'application/json' },
      body: JSON.stringify({ userId: '', password: 'password', roles: ['test'] }),
    })
    expect(response.status).toBe(412)
    expect(response.headers.get('x-error-message')).toBe('UserId could not be empty')
  })

  it('updates the api key of a user', async () => {
    const apiKey = await admin().generateNewApiKeyForUser({ userId })
    expect(apiKey.value.trim()).not.toBe('')
    expect((await admin().getUser({ userId })).apiKey).toBe(apiKey.value)
  })

  it('answers 404 for a user that does not exist', async () => {
    const response = await request('/admin/users/does-not-exist', { headers: bearer(adminToken) })
    expect(response.status).toBe(404)
  })

  it('updates the password of a user', async () => {
    expect((await admin().updatePasswordForUser({ userId, passwordUpdateRequest: { password: 'new-password' } })).value).toBe(true)
    const login = await apis().authApi.login({ login: { userId, password: 'new-password' } })
    expect(login.expirationDate.getTime()).toBeGreaterThan(Date.now())
  })

  it('updates the roles of a user', async () => {
    const user = await admin().updateRolesForUser({ userId, requestBody: ['adminRole'] })
    expect(user.roles).toEqual(['adminRole'])
    expect(user.grants).toEqual([
      { name: '*', read: true, write: true, administrate: true, grantType: 'BUCKET' },
      { name: '*', read: true, write: true, administrate: true, grantType: 'COLLECTION' },
    ])
  })

  it('deletes a user', async () => {
    expect((await admin().deleteUser({ userId })).value).toBe(true)
    await expect(apis().authApi.login({ login: { userId, password: 'new-password' } })).rejects.toThrow()
    // 2.0.0: a user that does not exist is 404 (1.x answered false)
    const again = await request(`/admin/users/${userId}`, { method: 'DELETE', headers: bearer(adminToken) })
    expect(again.status).toBe(404)
  })

  it('lists roles', async () => {
    const roles = await admin().listRoles()
    expect(roles.some(role => role.name === 'adminRole')).toBe(true)
  })

  it('adds a role', async () => {
    const role = await admin().addRole({ role: { name: roleName, isAdmin: false, collectionGrants: [] } })
    expect(role.name).toBe(roleName)
    expect(role.collectionGrants).toEqual([])
  })

  it('refuses a role without name with 412', async () => {
    const response = await request('/admin/roles', {
      method: 'PUT',
      headers: { ...bearer(adminToken), 'content-type': 'application/json' },
      body: JSON.stringify({ name: '', isAdmin: false, collectionGrants: [] }),
    })
    expect(response.status).toBe(412)
    expect(response.headers.get('x-error-message')).toBe('Role name could not be empty')
  })

  it('gets a role', async () => {
    const role = await admin().getRole({ roleName })
    expect(role).toEqual({ name: roleName, isAdmin: false, collectionGrants: [] })
    expect((await request('/admin/roles/does-not-exist', { headers: bearer(adminToken) })).status).toBe(404)
  })

  it('updates a role', async () => {
    const grant = { name: 'random', read: true, write: true, administrate: true, grantType: 'COLLECTION' as const }
    const role = await admin().updateRole({ roleName, updateRoleRequest: { isAdmin: true, collectionGrants: [grant] } })
    expect(role).toEqual({ name: roleName, isAdmin: true, collectionGrants: [grant] })
  })

  it('deletes a role', async () => {
    expect((await admin().deleteRole({ roleName })).value).toBe(true)
    expect((await admin().listRoles()).some(role => role.name === roleName)).toBe(false)
  })
})

describe('admin routes as user', () => {
  const routes: Array<[string, string, unknown?]> = [
    ['GET', '/admin/users'],
    ['PUT', '/admin/users', { userId: 'x', password: 'x', roles: [] }],
    ['PATCH', `/admin/users/${userId}/apikey`],
    ['PATCH', `/admin/users/${userId}/password`, { password: 'x' }],
    ['PATCH', `/admin/users/${userId}/roles`, ['adminRole']],
    ['DELETE', `/admin/users/${userId}`],
    ['GET', '/admin/roles'],
    ['PUT', '/admin/roles', { name: 'x', isAdmin: false, collectionGrants: [] }],
    ['GET', `/admin/roles/${roleName}`],
    ['PATCH', `/admin/roles/${roleName}`, { isAdmin: true, collectionGrants: [] }],
    ['DELETE', `/admin/roles/${roleName}`],
  ]

  it.each(routes)('%s %s answers 403 "user not authorized for request"', async (method, path, body) => {
    const response = await request(path, {
      method,
      headers: { ...bearer(userToken), 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-code')).toBe('4011')
    expect(response.headers.get('x-error-message')).toBe('user not authorized for request')
  })
})
