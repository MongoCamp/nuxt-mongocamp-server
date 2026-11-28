import { createHash } from 'node:crypto'
import type { Db } from 'mongodb'

/** Password hash of the Scala server (`AuthHolder.encryptPassword`): SHA-256, lower case hex. */
export function encryptPassword(password: string): string {
  return createHash('sha256').update(password, 'utf8').digest('hex')
}

export const adminCredentials = {
  user: 'admin',
  password: 'contract-admin-password',
  role: 'adminRole',
}

/** The user `mongocamp_test` with the role `test` of mongocamp-server `TestAdditions.insertUsersAndRoles`. */
export const testUserCredentials = {
  user: 'mongocamp_test',
  password: 'contract-test-password',
  role: 'test',
}

const grant = (name: string, read: boolean, write: boolean, administrate: boolean, grantType = 'COLLECTION') => ({ name, read, write, administrate, grantType })

/**
 * Writes the users and roles in the document shape of the Scala server (`MongoAuthHolder`), so every contract run also proves that the
 * server reads data written by the Scala server.
 */
export async function seedUsersAndRoles(db: Db, prefix = 'mc_'): Promise<void> {
  const users = db.collection(`${prefix}users`)
  const roles = db.collection(`${prefix}roles`)
  await users.insertMany([
    { userId: adminCredentials.user, password: encryptPassword(adminCredentials.password), apiKey: null, roles: [adminCredentials.role] },
    { userId: testUserCredentials.user, password: encryptPassword(testUserCredentials.password), apiKey: null, roles: [testUserCredentials.role] },
  ])
  await users.createIndex({ userId: 1 }, { unique: true })
  await roles.insertMany([
    {
      name: adminCredentials.role,
      isAdmin: true,
      collectionGrants: [grant('*', true, true, true), grant('*', true, true, true, 'BUCKET')],
    },
    {
      name: testUserCredentials.role,
      isAdmin: false,
      collectionGrants: [
        grant('geodata:locations', true, false, false),
        grant('accounts', true, true, false),
        grant('test', true, true, true),
        grant('users', true, true, true),
        grant('deleteTest', true, false, false),
      ],
    },
  ])
  await roles.createIndex({ name: 1 }, { unique: true })
}
