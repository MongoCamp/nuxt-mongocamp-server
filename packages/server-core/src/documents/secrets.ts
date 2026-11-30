import { parseCollectionName } from '../collections/names'
import type { MongocampDatabase } from '../database'

/**
 * Fields that the document routes never answer (2.1.0): the password hash of the users collection (`<AUTH_PREFIX>users` of the default
 * database). Admins can read that collection, but no client needs the hash; `GET /admin/users` never had it. Applied to list, find,
 * search, get, export, aggregate (the pipeline starts with `$unset` of them) and distinct of that collection; projections that copy
 * them under another name are refused. A `$lookup` from another collection into it is not covered.
 */
export const SecretUserFields = ['password'] as const

/** With `USERS_READ_HIDE_API_KEY` (2.6.0) the api key is a secret field too. */
export const SecretUserFieldsWithApiKey = ['password', 'apiKey'] as const

/** The secret fields of a collection by its full name (`mc_users`, `<default database>:mc_users`), empty for every other collection. */
export function secretFieldsOf(database: MongocampDatabase, collection: string): readonly string[] {
  const name = parseCollectionName(collection)
  const defaultDatabase = database.db().databaseName
  const inDefault = name.database === undefined || name.database === defaultDatabase
  if (!inDefault || name.name !== database.internalCollectionName('users')) {
    return []
  }
  return database.hidesUserApiKeys ? SecretUserFieldsWithApiKey : SecretUserFields
}

/** The document without the secret fields (top level), as a new object; the same object without secrets. */
export function withoutSecrets<T extends Record<string, unknown>>(document: T, fields: readonly string[]): T {
  if (fields.length === 0 || !fields.some(field => field in document)) {
    return document
  }
  return Object.fromEntries(Object.entries(document).filter(([key]) => !fields.includes(key))) as T
}

/** Whether a value (a projection) refers to a secret field by an expression (`'$password'`, `{ $concat: ['$password'] }`). */
export function referencesSecret(value: unknown, fields: readonly string[]): boolean {
  if (fields.length === 0) {
    return false
  }
  if (typeof value === 'string') {
    return fields.some(field => value === `$${field}` || value.startsWith(`$${field}.`))
  }
  if (Array.isArray(value)) {
    return value.some(entry => referencesSecret(entry, fields))
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some(entry => referencesSecret(entry, fields))
  }
  return false
}
