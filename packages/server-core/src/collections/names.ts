import type { Collection, Db } from 'mongodb'
import { BucketCollectionSuffix } from '../auth/model'
import type { MongocampDatabase } from '../database'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'

/**
 * Names of collections (`CollectionNameService.scala`, `DatabaseProvider.collection`): `name` in the default database, `database:name`
 * in another one. Grants use the same full names.
 */

export const CollectionSeparator = ':'
export const BucketChunksSuffix = '.chunks'
export const MaxNameLength = 120

export interface CollectionName {
  database?: string | undefined
  name: string
}

export function parseCollectionName(collection: string): CollectionName {
  const index = collection.indexOf(CollectionSeparator)
  return index < 0 ? { name: collection } : { database: collection.slice(0, index), name: collection.slice(index + CollectionSeparator.length) }
}

export function fullName(name: CollectionName): string {
  return name.database !== undefined ? `${name.database}${CollectionSeparator}${name.name}` : name.name
}

/** The database and the collection of a full name. */
export function collectionOf(database: MongocampDatabase, collection: string): Collection {
  const name = parseCollectionName(collection)
  return databaseOf(database, name).collection(name.name)
}

export function databaseOf(database: MongocampDatabase, name: CollectionName): Db {
  return name.database !== undefined ? database.db(name.database) : database.db()
}

/** The names of the collections of a database, sorted like the driver (`DatabaseProvider.collectionNames`). */
export async function collectionNames(db: Db): Promise<string[]> {
  const entries = await db.listCollections({}, { nameOnly: true }).toArray()
  return entries.map(entry => entry.name).sort()
}

/** 404 for a collection (or view) that does not exist (2.0.0; 1.x answered with empty lists or zero values). */
export async function requireExistingCollection(database: MongocampDatabase, collection: string): Promise<void> {
  const name = parseCollectionName(collection)
  if (!(await collectionNames(databaseOf(database, name))).includes(name.name)) {
    throw MongocampError.notFound(`the collection ${fullName(name)} does not exist`)
  }
}

function invalid(message: string): MongocampError {
  return MongocampError.badRequest(message, ErrorCodes.invalidCollectionName)
}

/** The names that belong to the server, to a bucket or to the database are not the business of a user. */
export function isReservedName(name: string, systemPrefix: string): boolean {
  return name.startsWith('system.')
    || name.endsWith(BucketCollectionSuffix)
    || name.endsWith(BucketChunksSuffix)
    || (systemPrefix !== '' && name.startsWith(systemPrefix))
}

export function checkSource(source: CollectionName, systemPrefix: string): void {
  if (isReservedName(source.name, systemPrefix)) {
    throw invalid(`the collection ${source.name} belongs to the server or to a bucket and cannot be renamed or copied here`)
  }
}

// Scala's Char.isControl: the C0 and C1 control characters
// eslint-disable-next-line no-control-regex
const controlCharacter = /[\u0000-\u001F\u007F-\u009F]/

/** The rules for the name of a collection that is created or the target of a rename or copy; `subject` starts the messages. */
export function checkName(name: string, systemPrefix: string, subject: string): void {
  if (name.trim() === '') {
    throw invalid(`${subject} is empty`)
  }
  if (name.length > MaxNameLength) {
    throw invalid(`${subject} is longer than ${MaxNameLength} characters`)
  }
  if (name.includes('$') || controlCharacter.test(name)) {
    throw invalid(`${subject} contains characters that are not allowed ($, control characters)`)
  }
  if (isReservedName(name, systemPrefix)) {
    throw invalid(`the name ${name} is reserved (system collections, the prefix of the server and the collections of a bucket)`)
  }
}

/** The target of a rename or copy, in the database of the source. Another database is refused. */
export function resolveTarget(source: CollectionName, target: string, defaultDatabase: string, systemPrefix: string): CollectionName {
  const parsed = parseCollectionName(target.trim())
  const sourceDatabase = source.database ?? defaultDatabase
  if (parsed.database !== undefined && parsed.database.toLowerCase() !== sourceDatabase.toLowerCase()) {
    throw invalid(`the target is in the database ${parsed.database}, the collection is in ${sourceDatabase}`)
  }
  checkName(parsed.name, systemPrefix, 'the name of the target')
  const resolved: CollectionName = { database: source.database, name: parsed.name }
  if (resolved.name === source.name) {
    throw invalid('the target is the collection itself')
  }
  return resolved
}
