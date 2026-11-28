import { describe, expect, it } from 'vitest'
import { StaticAuthHolder } from '../src/auth/holder'
import { encodeToken } from '../src/auth/jwt'
import type { Role, UserInformation } from '../src/auth/model'
import { AuthorizedUser, encryptPassword, mergeGrants } from '../src/auth/model'
import { readCredentials } from '../src/auth/service'
import { ConfigStore } from '../src/config/store'

const grant = (name: string, read: boolean, write: boolean, administrate: boolean, grantType = 'COLLECTION') => ({ name, read, write, administrate, grantType })

const testRole: Role = {
  name: 'test',
  isAdmin: false,
  collectionGrants: [
    grant('geodata:locations', true, false, false),
    grant('accounts', true, true, false),
    grant('test', true, true, true),
    grant('photos', true, false, false, 'BUCKET'),
    grant('photos', false, true, false, 'BUCKET_META'),
  ],
}
const adminRole: Role = { name: 'adminRole', isAdmin: true, collectionGrants: [grant('*', true, true, true), grant('*', true, true, true, 'BUCKET')] }
const userInformation = (roles: string[]): UserInformation => ({ userId: 'u', password: 'x', apiKey: null, roles })

const user = new AuthorizedUser(userInformation(['test']), [testRole])
const admin = new AuthorizedUser(userInformation(['adminRole']), [adminRole])

// ported from mongocamp-server `tests/CollectionGrantSuite.scala`
describe('collection grants', () => {
  it('an admin may do everything on every collection', () => {
    expect([admin.canRead('anything'), admin.canWrite('anything'), admin.canAdministrate('anything')]).toEqual([true, true, true])
  })

  it('a user is limited by the flags of the grant of the collection', () => {
    expect([user.canRead('geodata:locations'), user.canWrite('geodata:locations'), user.canAdministrate('geodata:locations')]).toEqual([true, false, false])
    expect([user.canRead('accounts'), user.canWrite('accounts'), user.canAdministrate('accounts')]).toEqual([true, true, false])
    expect([user.canRead('test'), user.canWrite('test'), user.canAdministrate('test')]).toEqual([true, true, true])
  })

  it('compares the name of the collection ignoring the case', () => {
    expect(user.canWrite('ACCOUNTS')).toBe(true)
  })

  it('a collection without a grant is not accessible', () => {
    expect([user.canRead('other'), user.canWrite('other'), user.canAdministrate('other')]).toEqual([false, false, false])
  })

  it('resolves the permissions of a collection with the same matcher', () => {
    expect(user.permissionsFor('ACCOUNTS')).toEqual({ name: 'ACCOUNTS', read: true, write: true, administrate: false })
    expect(admin.permissionsFor('anything').administrate).toBe(true)
    expect(user.permissionsForAll(['accounts', 'other']).map(permission => permission.name)).toEqual(['accounts'])
  })

  it('a bucket meta grant is a grant for the .files collection of the bucket', () => {
    expect(user.canWrite('photos.files')).toBe(true)
    expect(user.canRead('photos.files')).toBe(false)
    const allMeta = new AuthorizedUser(userInformation(['meta']), [{ name: 'meta', isAdmin: false, collectionGrants: [grant('*', true, false, false, 'BUCKET_META')] }])
    expect(allMeta.canRead('any.files')).toBe(true)
    expect(allMeta.canRead('any')).toBe(false)
  })

  it('checks bucket rights', () => {
    expect(user.hasBucketRight('PHOTOS', 'read')).toBe(true)
    expect(user.hasBucketRight('photos', 'write')).toBe(true)
    expect(user.hasBucketRight('photos', 'administrate')).toBe(false)
    expect(user.hasBucketRight('other', 'read')).toBe(false)
    expect(admin.hasBucketRight('other', 'administrate')).toBe(true)
  })

  it('merges the grants of several roles per name and type, sorted', () => {
    const merged = mergeGrants([
      { name: 'a', isAdmin: false, collectionGrants: [grant('x', true, false, false)] },
      { name: 'b', isAdmin: false, collectionGrants: [grant('x', false, true, false), grant('*', true, true, true, 'BUCKET')] },
    ])
    expect(merged).toEqual([grant('*', true, true, true, 'BUCKET'), grant('x', true, true, false)])
    expect(admin.toProfile().grants).toEqual([grant('*', true, true, true, 'BUCKET'), grant('*', true, true, true)])
  })
})

describe('token', () => {
  it('is an HS256 JWT with user, isAdmin, expiration and a unique id', () => {
    const expiresAt = new Date('2030-01-01T00:00:00Z')
    const first = encodeToken({ user: 'admin', isAdmin: true, expiresAt, issuer: 'mongocamp-server/1.0.0' }, 'secret')
    const second = encodeToken({ user: 'admin', isAdmin: true, expiresAt, issuer: 'mongocamp-server/1.0.0' }, 'secret')
    expect(first).not.toBe(second)
    const [header, payload] = first.split('.').slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>)
    expect(header).toEqual({ typ: 'JWT', alg: 'HS256' })
    expect(payload).toMatchObject({ iss: 'mongocamp-server/1.0.0', exp: 1893456000, user: 'admin', isAdmin: true })
    expect(payload!.jti).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe('credentials of a request', () => {
  it('reads bearer, basic and api key', () => {
    const basic = Buffer.from('user:pass:word').toString('base64')
    expect(readCredentials(new Request('http://x', { headers: { Authorization: 'Bearer abc' } }))).toEqual({ bearer: 'abc' })
    expect(readCredentials(new Request('http://x', { headers: { Authorization: `basic ${basic}` } }))).toEqual({ basic: { username: 'user', password: 'pass:word' } })
    expect(readCredentials(new Request('http://x', { headers: { 'X-AUTH-APIKEY': 'key' } }))).toEqual({ apiKey: 'key' })
    expect(readCredentials(new Request('http://x'))).toEqual({})
  })
})

describe('static auth holder (AUTH_HANDLER=static)', () => {
  const config = new ConfigStore({
    env: {
      AUTH_HANDLER: 'static',
      AUTH_USERS: JSON.stringify([
        JSON.stringify({ userId: 'Static', password: 'secret', apiKey: 'key-1', roles: ['reader'] }),
        '{}',
        'not json',
      ]),
      AUTH_ROLES: JSON.stringify([JSON.stringify({ name: 'Reader', isAdmin: false, collectionGrants: [grant('books', true, false, false)] })]),
    },
  })
  const holder = new StaticAuthHolder(config)

  it('reads the users and roles of the configuration and ignores entries that are not valid', async () => {
    expect((await holder.allUsers(undefined, {})).items.map(entry => entry.userId)).toEqual(['Static'])
    expect((await holder.allRoles(undefined, {})).items.map(entry => entry.name)).toEqual(['Reader'])
  })

  it('compares names ignoring the case and the password by its hash', async () => {
    expect((await holder.findUserWithPassword('static', encryptPassword('secret'))).userId).toBe('Static')
    await expect(holder.findUserWithPassword('static', encryptPassword('wrong'))).rejects.toThrow('user or password does not exists')
    expect((await holder.findUserByApiKeyOption('key-1'))?.userId).toBe('Static')
    expect((await holder.findRoles(['READER'])).map(role => role.name)).toEqual(['Reader'])
  })

  it('filters users by a part of the id', async () => {
    expect((await holder.allUsers('tat', {})).items).toHaveLength(1)
    expect((await holder.allUsers('nobody', {})).items).toHaveLength(0)
  })
})
