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

/**
 * Writes the admin user and role in the document shape of the Scala server (`MongoAuthHolder.createIndicesAndInitData`), so every
 * contract run also proves that the server reads data written by the Scala server.
 */
export async function seedAdmin(db: Db, prefix = 'mc_'): Promise<void> {
  await db.collection(`${prefix}users`).insertOne({
    userId: adminCredentials.user,
    password: encryptPassword(adminCredentials.password),
    apiKey: null,
    roles: [adminCredentials.role],
  })
  await db.collection(`${prefix}users`).createIndex({ userId: 1 }, { unique: true })
  await db.collection(`${prefix}roles`).insertOne({
    name: adminCredentials.role,
    isAdmin: true,
    collectionGrants: [
      { name: '*', read: true, write: true, administrate: true, grantType: 'COLLECTION' },
      { name: '*', read: true, write: true, administrate: true, grantType: 'BUCKET' },
    ],
  })
  await db.collection(`${prefix}roles`).createIndex({ name: 1 }, { unique: true })
}
