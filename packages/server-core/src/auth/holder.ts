import { randomBytes } from 'node:crypto'
import type { Collection, Document, Filter } from 'mongodb'
import { MongoServerError } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import type { ConfigStore } from '../config/store'
import type { MongocampDatabase } from '../database'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import type { PaginationInfo, Paging } from '../http/paging'
import { DefaultRowsPerPage, paginateList, paginationInfo, resolvePaging } from '../http/paging'
import type { Role, UserInformation } from './model'
import { AllNames, GrantTypes, toRole, toUserInformation } from './model'
import { hashPassword, legacyPasswordHash, sameSecret } from './password'

/** Where users and roles come from (`AuthHolder.scala`): the database (`AUTH_HANDLER=mongo`) or the configuration (`static`). */
export interface AuthHolder {
  readonly kind: 'mongo' | 'static'
  allUsers: (filter: string | undefined, paging: Paging) => Promise<{ items: UserInformation[], info: PaginationInfo }>
  allRoles: (filter: string | undefined, paging: Paging) => Promise<{ items: Role[], info: PaginationInfo }>
  findUserOption: (userId: string) => Promise<UserInformation | undefined>
  /** Replaces a password hash of the old format after a login (only while the stored hash is still `oldHash`). */
  upgradePassword: (userId: string, oldHash: string, newHash: string) => Promise<void>
  findUserByApiKeyOption: (apiKey: string) => Promise<UserInformation | undefined>
  findRoles: (names: string[]) => Promise<Role[]>
}

export const AuthErrors = {
  // 2.1.0: names the user (the Scala text had an empty name)
  userNotFound: (userId: string) => new MongocampError(`user ${userId} does not exist`, 404),
  userOrPassword: () => new MongocampError('user or password does not exists', 401),
  apiKey: () => new MongocampError('apiKey not valid', 401),
  badConfiguration: () => new MongocampError('Authentication method not configured correctly', 501, 5001),
}

export async function findUser(holder: AuthHolder, userId: string): Promise<UserInformation> {
  const user = await holder.findUserOption(userId)
  if (!user) {
    throw AuthErrors.userNotFound(userId)
  }
  return user
}

export async function findRole(holder: AuthHolder, name: string): Promise<Role | undefined> {
  return (await holder.findRoles([name]))[0]
}

/** The index of the api-key lookup: partial on string values, since users without a key store `null`. */
export const ApiKeyIndex = {
  key: { apiKey: 1 },
  partialFilter: { apiKey: { $type: 'string' } },
  uniqueName: 'apiKey_unique',
  lookupName: 'apiKey_lookup',
} as const

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError && [11000, 11001].includes(Number(error.code?.valueOf()))
}

const alphanumeric = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export function randomAlphanumeric(length: number): string {
  return Array.from(randomBytes(length), byte => alphanumeric[byte % alphanumeric.length]).join('')
}

function containsFilter(field: string, filter: string | undefined): Filter<Document> {
  // the Scala server put the filter into the expression as it is, so a filter can be a regular expression
  return filter ? { [field]: { $regex: `(.*?)${filter}(.*?)`, $options: 'i' } } : {}
}

async function paginate<T>(collection: Collection, filter: Filter<Document>, paging: Paging, map: (document: Document) => T) {
  const { rows, page, skip } = resolvePaging(paging)
  const count = await collection.countDocuments(filter)
  const documents = await collection.find(filter).skip(skip).limit(rows).toArray()
  return { items: documents.map(map), info: paginationInfo(count, rows, page) }
}

/** Users and roles in the database (`MongoAuthHolder.scala`), collections `<AUTH_PREFIX>users` and `<AUTH_PREFIX>roles`. */
export class MongoAuthHolder implements AuthHolder {
  readonly kind = 'mongo' as const

  constructor(private readonly database: MongocampDatabase, private readonly config: ConfigStore) {}

  get users(): Collection {
    return this.database.db().collection(this.database.internalCollectionName('users'))
  }

  get rolesCollection(): Collection {
    return this.database.db().collection(this.database.internalCollectionName('roles'))
  }

  /** Creates the indexes and, for an empty user collection, the user `admin` with a random password that is printed once. */
  async createIndicesAndInitData(log: (message: string) => void = console.info, warn: (message: string) => void = console.warn): Promise<void> {
    if (await this.users.countDocuments({}, { limit: 1 }) === 0) {
      const password = randomAlphanumeric(10)
      await this.users.insertOne({ userId: 'admin', password: await hashPassword(password), apiKey: null, roles: ['adminRole'] })
      if (!(await findRole(this, 'adminRole'))) {
        await this.rolesCollection.insertOne({
          name: 'adminRole',
          isAdmin: true,
          collectionGrants: [
            { name: AllNames, read: true, write: true, administrate: true, grantType: GrantTypes.collection },
            { name: AllNames, read: true, write: true, administrate: true, grantType: GrantTypes.bucket },
          ],
        })
      }
      log(['****************************************', '* user: admin', `* Password: ${password}`, '****************************************'].join('\n'))
    }
    await this.users.createIndex({ userId: 1 }, { unique: true })
    await this.rolesCollection.createIndex({ name: 1 }, { unique: true })
    await this.createApiKeyIndex(warn, log)
    await this.createProfileIndexes(warn)
  }

  /**
   * 3.0.0 (plan 12 phase 22): unique partial indexes on `email` and on the linked identities, only over the users that have them (2.x
   * users without the fields are not touched). Duplicates in old data make the start warn instead of fail.
   */
  async createProfileIndexes(warn: (message: string) => void = console.warn): Promise<void> {
    const indexes: Array<{ key: Record<string, 1>, name: string, partialFilterExpression: Document }> = [
      { key: { email: 1 }, name: 'mongocamp_email', partialFilterExpression: { email: { $type: 'string' } } },
      { key: { 'identities.provider': 1, 'identities.subject': 1 }, name: 'mongocamp_identities', partialFilterExpression: { 'identities.subject': { $type: 'string' } } },
    ]
    for (const { key, name, partialFilterExpression } of indexes) {
      try {
        await this.users.createIndex(key, { name, unique: true, partialFilterExpression })
      }
      catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error
        }
        warn(`users share a value of ${Object.keys(key).join(' + ')}, the unique index ${name} was not created: ${(error as Error).message}`)
      }
    }
  }

  /** 3.0.0: the user with this e-mail address (lower case), if any. */
  async findUserByEmailOption(email: string): Promise<UserInformation | undefined> {
    const document = await this.users.findOne({ email: { $eq: email.trim().toLowerCase() } })
    return document === null ? undefined : toUserInformation(document)
  }

  /** 3.0.0: changes the profile fields of a user; 409 for an e-mail address another user has. */
  async updateProfile(userId: string, update: { set: Record<string, unknown>, unset: string[] }): Promise<UserInformation> {
    await findUser(this, userId)
    const operations = {
      ...(Object.keys(update.set).length > 0 ? { $set: update.set } : {}),
      ...(update.unset.length > 0 ? { $unset: Object.fromEntries(update.unset.map(field => [field, ''])) } : {}),
    }
    if (Object.keys(operations).length > 0) {
      try {
        await this.users.updateOne({ userId }, operations)
      }
      catch (error) {
        throw isDuplicateKeyError(error) ? new MongocampError('another user has this e-mail address', 409, ErrorCodes.duplicateUser) : error
      }
    }
    return findUser(this, userId)
  }

  /** 3.0.0: the time of the last login (`/auth/login` and the auth flows), not of every request. */
  async touchLogin(userId: string): Promise<void> {
    await this.users.updateOne({ userId }, { $set: { lastLoginAt: new Date() } })
  }

  /**
   * Unique index for the api-key lookup, partial on string values (users without a key store `null`). A database in which two users share
   * a key (possible with the Scala server, which had no index) gets a non-unique index instead, so the start never fails on old data.
   * 2.9.0: an empty key means no key — stored `""` (Scala server, admin UIs that sent `""` for "none") becomes `null` first, otherwise
   * every such user shares the key `""` and the index can never be unique.
   */
  async createApiKeyIndex(warn: (message: string) => void = console.warn, log: (message: string) => void = console.info): Promise<void> {
    const cleared = await this.users.updateMany({ apiKey: '' }, { $set: { apiKey: null } })
    if (cleared.modifiedCount > 0) {
      log(`${cleared.modifiedCount} users had an empty apiKey, stored as no key (null)`)
    }
    try {
      await this.users.createIndex(ApiKeyIndex.key, { name: ApiKeyIndex.uniqueName, unique: true, partialFilterExpression: ApiKeyIndex.partialFilter })
    }
    catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error
      }
      warn(`users share an apiKey, created the index ${ApiKeyIndex.lookupName} without uniqueness: ${(error as Error).message}`)
      await this.users.createIndex(ApiKeyIndex.key, { name: ApiKeyIndex.lookupName, partialFilterExpression: ApiKeyIndex.partialFilter })
      return
    }
    // the fallback of an earlier start is no longer needed once the duplicates are gone
    if (await this.users.indexExists(ApiKeyIndex.lookupName)) {
      await this.users.dropIndex(ApiKeyIndex.lookupName)
    }
  }

  async allUsers(filter: string | undefined, paging: Paging) {
    return paginate(this.users, containsFilter('userId', filter), paging, toUserInformation)
  }

  async allRoles(filter: string | undefined, paging: Paging) {
    return paginate(this.rolesCollection, containsFilter('name', filter), paging, toRole)
  }

  async findUserOption(userId: string): Promise<UserInformation | undefined> {
    const document = await this.users.findOne({ userId })
    return document ? toUserInformation(document) : undefined
  }

  async upgradePassword(userId: string, oldHash: string, newHash: string): Promise<void> {
    await this.users.updateOne({ userId, password: oldHash }, { $set: { password: newHash } })
  }

  async findUserByApiKeyOption(apiKey: string): Promise<UserInformation | undefined> {
    // the `$type` makes the query match the partial filter of the index, a plain equality would scan the collection
    const document = await this.users.findOne({ apiKey: { $eq: apiKey, $type: 'string' } })
    return document ? toUserInformation(document) : undefined
  }

  async findRoles(names: string[]): Promise<Role[]> {
    const documents = await this.rolesCollection.find({ name: { $in: names } }).toArray()
    return documents.map(toRole)
  }

  async addUser(user: UserInformation): Promise<UserInformation> {
    if (await this.findUserOption(user.userId)) {
      throw MongocampError.badRequest('User already exists.')
    }
    try {
      await this.users.insertOne({ ...user, password: await hashPassword(user.password) })
    }
    catch (error) {
      // 3.0.0: the unique e-mail address (or identity) of another user
      throw isDuplicateKeyError(error) ? new MongocampError('another user has this e-mail address or identity', 409, ErrorCodes.duplicateUser) : error
    }
    return findUser(this, user.userId)
  }

  async updateUserRoles(userId: string, roles: string[]): Promise<UserInformation> {
    await findUser(this, userId)
    await this.users.updateOne({ userId }, { $set: { roles } })
    return findUser(this, userId)
  }

  async deleteUser(userId: string): Promise<boolean> {
    const result = await this.users.deleteOne({ userId })
    return result.acknowledged && result.deletedCount === 1
  }

  /** Sets the password; `matched` tells whether the user exists, `modified` whether the password changed. */
  async updatePassword(userId: string, password: string): Promise<{ matched: boolean, modified: boolean }> {
    await findUser(this, userId)
    const result = await this.users.updateOne({ userId }, { $set: { password: await hashPassword(password) } })
    return { matched: result.matchedCount === 1, modified: result.acknowledged && result.modifiedCount === 1 }
  }

  async updateApiKey(userId: string): Promise<{ apiKey: string, user: UserInformation }> {
    await findUser(this, userId)
    const apiKey = randomAlphanumeric(this.config.number(ConfigKeys.AuthApiKeyLength))
    const result = await this.users.updateOne({ userId }, { $set: { apiKey } })
    if (!(result.acknowledged && result.modifiedCount === 1)) {
      throw MongocampError.badRequest('could not update apikey for user')
    }
    return { apiKey, user: await findUser(this, userId) }
  }

  async addRole(role: Role): Promise<Role> {
    if (await findRole(this, role.name)) {
      throw MongocampError.badRequest('UserRole already exists.')
    }
    await this.rolesCollection.insertOne({ ...role })
    const created = await findRole(this, role.name)
    if (!created) {
      throw MongocampError.badRequest('could not create UserRole')
    }
    return created
  }

  async updateRole(name: string, update: Pick<Role, 'isAdmin' | 'collectionGrants'>): Promise<Role> {
    if (!(await findRole(this, name))) {
      throw new MongocampError('UserRole not exists.', 404)
    }
    await this.rolesCollection.updateOne({ name }, { $set: { isAdmin: update.isAdmin, collectionGrants: update.collectionGrants } })
    const updated = await findRole(this, name)
    if (!updated) {
      throw MongocampError.badRequest('could not create UserRole')
    }
    return updated
  }

  async deleteRole(name: string): Promise<boolean> {
    const result = await this.rolesCollection.deleteOne({ name })
    return result.acknowledged && result.deletedCount === 1
  }
}

function parseJsonEntries<T>(entries: string[], map: (document: Record<string, unknown>) => T, isValid: (document: Record<string, unknown>) => boolean): T[] {
  return entries.flatMap((entry) => {
    try {
      const document: unknown = JSON.parse(entry)
      return document && typeof document === 'object' && !Array.isArray(document) && isValid(document as Record<string, unknown>)
        ? [map(document as Record<string, unknown>)]
        : []
    }
    catch {
      return []
    }
  })
}

/**
 * Users and roles from the configuration (`StaticAuthHolder.scala`): `AUTH_USERS` and `AUTH_ROLES` are lists of JSON objects, the
 * passwords of the users are given in plain text. Names are compared ignoring the case. Entries that are not valid are ignored.
 */
export class StaticAuthHolder implements AuthHolder {
  readonly kind = 'static' as const
  private readonly users: UserInformation[]
  private readonly roles: Role[]

  constructor(config: ConfigStore) {
    this.users = parseJsonEntries(config.list(ConfigKeys.AuthUsers), toUserInformation, document => typeof document.userId === 'string' && typeof document.password === 'string')
      // the passwords are plain text (as in 1.x) or a hash of `auth/password.ts` (`scrypt$...`, 2.0.0); plain text is kept as the
      // SHA-256 of the old format in memory, a login cannot store a new hash in the configuration
      .map(user => ({ ...user, password: user.password.startsWith('scrypt$') ? user.password : legacyPasswordHash(user.password) }))
    this.roles = parseJsonEntries(config.list(ConfigKeys.AuthRoles), toRole, document => typeof document.name === 'string' && typeof document.isAdmin === 'boolean')
  }

  async allUsers(filter: string | undefined, paging: Paging) {
    const filtered = this.users.filter(user => user.userId.toLowerCase().includes((filter ?? user.userId).toLowerCase()))
    return paginateList(filtered, { rowsPerPage: paging.rowsPerPage ?? DefaultRowsPerPage, page: paging.page ?? 1 })
  }

  async allRoles(filter: string | undefined, paging: Paging) {
    const filtered = this.roles.filter(role => role.name.toLowerCase().includes((filter ?? role.name).toLowerCase()))
    return paginateList(filtered, { rowsPerPage: paging.rowsPerPage ?? DefaultRowsPerPage, page: paging.page ?? 1 })
  }

  async findUserOption(userId: string) {
    return this.users.find(user => user.userId.toLowerCase() === userId.toLowerCase())
  }

  async upgradePassword(): Promise<void> {
    // the users of the configuration cannot be changed
  }

  async findUserByApiKeyOption(apiKey: string) {
    // every user is compared, in constant time: the time of the answer shows neither which key nor how much of it matched
    let found: UserInformation | undefined
    for (const user of this.users) {
      if (typeof user.apiKey === 'string' && user.apiKey !== '' && sameSecret(user.apiKey, apiKey) && found === undefined) {
        found = user
      }
    }
    return found
  }

  async findRoles(names: string[]) {
    return names.flatMap(name => this.roles.filter(role => role.name.toLowerCase() === name.toLowerCase()).slice(0, 1))
  }
}

export function createAuthHolder(database: MongocampDatabase, config: ConfigStore): AuthHolder {
  const handler = config.string(ConfigKeys.AuthHandler).toLowerCase()
  if (handler === 'mongo') {
    return new MongoAuthHolder(database, config)
  }
  if (handler === 'static') {
    return new StaticAuthHolder(config)
  }
  throw new MongocampError('Unknown Auth Handler defined', 500)
}
