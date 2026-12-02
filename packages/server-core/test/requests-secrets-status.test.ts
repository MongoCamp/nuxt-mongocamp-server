import { Int32, Long } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { readGrant, readLogin, readRole, readRoleNames, readUpdateRole, readUserInformation } from '../src/auth/requests'
import { removeServerFields, toCollectionStatus } from '../src/collections/status'
import type { MongocampDatabase } from '../src/database'
import { referencesSecret, secretFieldsOf, withoutSecrets } from '../src/documents/secrets'

const decodeFailure = (field: string) => expect.objectContaining({ status: 400, code: 4001, additionalInfo: `field ${field}` })

function refused(body: () => unknown): unknown {
  try {
    body()
  }
  catch (error) {
    return error
  }
  throw new Error('expected a failure')
}

describe('the bodies of the auth and admin routes', () => {
  it('reads a login and refuses missing or wrong fields', () => {
    expect(readLogin({ userId: 'ann', password: 'pw' })).toEqual({ userId: 'ann', password: 'pw' })
    expect(refused(() => readLogin({ userId: 'ann' }))).toEqual(decodeFailure('password'))
    expect(refused(() => readLogin({ userId: 5, password: 'pw' }))).toEqual(decodeFailure('userId'))
    expect(refused(() => readLogin([]))).toEqual(decodeFailure('body'))
  })

  it('reads a new user: api key and roles are optional', () => {
    expect(readUserInformation({ userId: 'u', password: 'p' })).toEqual({ userId: 'u', password: 'p', apiKey: null, roles: [] })
    expect(readUserInformation({ userId: 'u', password: 'p', apiKey: 'k', roles: ['a'] })).toEqual({ userId: 'u', password: 'p', apiKey: 'k', roles: ['a'] })
    // 2.9.0: an empty key is no key (admin UIs send "" for none)
    expect(readUserInformation({ userId: 'u', password: 'p', apiKey: '' }).apiKey).toBeNull()
    expect(refused(() => readUserInformation({ userId: 'u', password: 'p', roles: ['a', 1] }))).toEqual(decodeFailure('roles'))
  })

  it('reads roles and their grants, naming the grant that does not fit', () => {
    const grant = { name: 'c', read: true, write: false, administrate: false, grantType: 'COLLECTION' }
    expect(readRole({ name: 'r', isAdmin: false, collectionGrants: [grant] })).toEqual({ name: 'r', isAdmin: false, collectionGrants: [grant] })
    expect(readRole({ name: 'r', isAdmin: true })).toEqual({ name: 'r', isAdmin: true, collectionGrants: [] })
    expect(readUpdateRole({ isAdmin: false, collectionGrants: null })).toEqual({ isAdmin: false, collectionGrants: [] })
    expect(refused(() => readGrant('x', 2))).toEqual(decodeFailure('collectionGrants[2]'))
    expect(refused(() => readRole({ name: 'r', isAdmin: 'yes' }))).toEqual(decodeFailure('isAdmin'))
    expect(readRoleNames(['a', 'b'])).toEqual(['a', 'b'])
    expect(refused(() => readRoleNames('a'))).toEqual(decodeFailure('body'))
  })
})

describe('secret fields', () => {
  const database = { db: () => ({ databaseName: 'main' }), internalCollectionName: (name: string) => `mc_${name}` } as unknown as MongocampDatabase

  it('are the password of the users collection of the default database only', () => {
    expect(secretFieldsOf(database, 'mc_users')).toEqual(['password'])
    expect(secretFieldsOf(database, 'main:mc_users')).toEqual(['password'])
    expect(secretFieldsOf(database, 'other:mc_users')).toEqual([])
    expect(secretFieldsOf(database, 'users')).toEqual([])
  })

  it('include the api key with USERS_READ_HIDE_API_KEY (2.6.0)', () => {
    const hiding = { ...database, db: database.db, internalCollectionName: database.internalCollectionName, hidesUserApiKeys: true } as unknown as MongocampDatabase
    expect(secretFieldsOf(hiding, 'mc_users')).toEqual(['password', 'apiKey'])
    expect(secretFieldsOf(hiding, 'other:mc_users')).toEqual([])
  })

  it('are removed from a document, which stays the same object without them', () => {
    const plain = { a: 1 }
    expect(withoutSecrets(plain, ['password'])).toBe(plain)
    expect(withoutSecrets({ a: 1, password: 'x' }, ['password'])).toEqual({ a: 1 })
    expect(withoutSecrets({ password: 'x' }, [])).toEqual({ password: 'x' })
  })

  it('are found in projection expressions at any depth', () => {
    expect(referencesSecret('$password', ['password'])).toBe(true)
    expect(referencesSecret('$password.hash', ['password'])).toBe(true)
    expect(referencesSecret({ copy: { $concat: ['x', '$password'] } }, ['password'])).toBe(true)
    expect(referencesSecret({ name: '$userId', n: 1 }, ['password'])).toBe(false)
    expect(referencesSecret('$passwordHint', ['password'])).toBe(false)
    expect(referencesSecret('$password', [])).toBe(false)
  })
})

describe('the status of a collection', () => {
  it('reads the numbers of collStats in any BSON number type', () => {
    const status = toCollectionStatus({ ns: 'db.c', size: new Long(1024), count: new Int32(3), storageSize: 4096, avgObjSize: 341.3, nindexes: 2, indexSizes: { _id_: 4096 }, totalIndexSize: 8192, ok: 1 })
    expect(status).toMatchObject({ ns: 'db.c', collectionType: 'Standard', size: 1024, count: 3, storageSize: 4096, avgObjSize: 341, nindexes: 2, indexSizes: { _id_: 4096 }, totalIndexSize: 8192, ok: 1 })
    expect(toCollectionStatus({})).toMatchObject({ ns: '-', size: 0, count: 0, indexSizes: {} })
  })

  it('leaves out the host, the namespace and the local time, also nested', () => {
    expect(removeServerFields({ host: 'h:27017', ok: 1, wiredTiger: { ns: 'x', cache: 1 }, list: [{ localTime: 1, a: 2 }] })).toEqual({ ok: 1, wiredTiger: { cache: 1 }, list: [{ a: 2 }] })
  })
})
