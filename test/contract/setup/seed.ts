import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Db } from 'mongodb'
import { GridFSBucket } from 'mongodb'
import { convertFields, decodeAny, parseJson } from '@sfxcode/mongocamp-server-core'

/** Password hash of the Scala server (`AuthHolder.encryptPassword`): SHA-256, lower case hex. */
export function encryptPassword(password: string): string {
  return createHash('sha256').update(password, 'utf8').digest('hex')
}

/** The job of mongocamp-test-server `CountingTestJob` (cron in the syntax of croner). */
export const CountingTestJob = { name: 'CountingTestJob', className: 'dev.mongocamp.server.test.CountingTestJob', description: '', cronExpression: '*/5 * * * * *', group: 'Default', priority: 1 }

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
export async function seedUsersAndRoles(db: Db, geodataDatabase: string, prefix = 'mc_'): Promise<void> {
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
        grant(`${geodataDatabase}:locations`, true, false, false),
        grant('accounts', true, true, false),
        grant('test', true, true, true),
        grant('users', true, true, true),
        grant('deleteTest', true, false, false),
      ],
    },
  ])
  await roles.createIndex({ name: 1 }, { unique: true })
}

/** A fixture of mongocamp-server `mongocamp-test-server/src/main/resources`, decoded like a request body (whole numbers are Int64). */
/** A PNG of one pixel for the image of the bucket `sample-files`. */
export const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

export function fixtureBytes(name: string): Buffer {
  return readFileSync(new URL(`../fixtures/${name}`, import.meta.url))
}

function fixture(name: string): Record<string, unknown>[] {
  const list = parseJson(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8')) as unknown[]
  return list.map(entry => convertFields(decodeAny(entry) as Record<string, unknown>))
}

/**
 * The collections of mongocamp-server `TestAdditions.importData`: `accounts`, `users` (twice), `pokemon`, `test` and `admin-test` with an
 * index, and the database for `geodata` with `locations` (2dsphere index) and `companies`.
 */
export async function seedTestData(db: Db, geodata: Db): Promise<void> {
  await db.collection('accounts').insertMany(fixture('accounts'))
  await db.collection('users').insertMany(fixture('users'))
  await db.collection('users').insertMany(fixture('users'))
  await db.collection('pokemon').insertMany(fixture('pokedex'))
  await db.collection('test').createIndex({ index: 1 })
  await db.collection('admin-test').createIndex({ index: 1 })
  const locations = fixture('geodata').map((element) => {
    const [latitude, longitude] = String(element.geodata).split(', ').map(Number)
    return {
      name: element.name,
      geodata: { type: 'Point', coordinates: [longitude, latitude] },
      type: 'company',
      checkedAt: new Date(Number(String(element.checkedAt))),
    }
  })
  await geodata.collection('locations').insertMany(locations.map(location => ({ ...location })))
  await geodata.collection('locations').createIndex({ geodata: '2dsphere' })
  await geodata.collection('companies').insertMany(locations.map(location => ({ ...location })))
  // the bucket of mongocamp-server `TestAdditions.importData`: accounts.json, geodata.json, users.json and mongocamp.png
  const files = new GridFSBucket(db, { bucketName: 'sample-files' })
  for (const [name, bytes] of [['accounts.json', fixtureBytes('accounts.json')], ['geodata.json', fixtureBytes('geodata.json')], ['users.json', fixtureBytes('users.json')], ['mongocamp.png', samplePng]] as const) {
    await new Promise<void>((resolve, reject) => {
      files.openUploadStream(name, { metadata: { fileName: name } }).on('finish', () => resolve()).on('error', reject).end(bytes)
    })
  }
}
