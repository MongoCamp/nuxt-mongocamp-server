import { createHash } from 'node:crypto'
import type { Collection } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import type { ConfigStore } from '../config/store'
import type { MongocampDatabase } from '../database'
import type { UserInformation } from './model'

/**
 * Valid tokens and their users (`TokenCache.scala`).
 *
 * Every instance holds the tokens it issued in memory. With `AUTH_CACHE_DB` (default) the tokens are also stored in the collection
 * `<AUTH_PREFIX>token_cache` as `{ token: sha256(token), userId, validTo }`, so other instances (and restarts) know them; the memory copy
 * then lives 5 minutes. Without `AUTH_CACHE_DB` the memory copy lives `AUTH_EXPIRING_DURATION`.
 */

export const TokenCacheKeys = { token: 'token', validTo: 'validTo', userId: 'userId' } as const

/** The database holds the SHA-256 of a token, not the token: whoever can read the collection cannot use the tokens. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

// entries written before 1.9.2 hold the token itself, they are still found until they expire
function storedTokenValues(token: string): string[] {
  return [hashToken(token), token]
}

function tokenFilter(token: string) {
  return { [TokenCacheKeys.token]: { $in: storedTokenValues(token) } }
}

interface MemoryEntry {
  user: UserInformation
  expiresAt: number
}

const memoryDurationWithDatabase = 5 * 60_000

export class TokenCache {
  private readonly memory = new Map<string, MemoryEntry>()
  // tokens that were replaced by a refresh: token -> epoch millis from which they are no longer valid
  private readonly superseded = new Map<string, number>()

  constructor(
    private readonly database: MongocampDatabase,
    private readonly config: ConfigStore,
    /** Reads the current user of a token that is only known to the database. */
    private readonly findUser: (userId: string) => Promise<UserInformation | undefined>,
    private readonly now: () => number = Date.now,
  ) {}

  private get useDatabase(): boolean {
    return this.config.boolean(ConfigKeys.AuthCacheDb)
  }

  get collection(): Collection {
    return this.database.db().collection(this.database.internalCollectionName('token_cache'))
  }

  private get memoryDuration(): number {
    return this.useDatabase ? memoryDurationWithDatabase : this.config.number(ConfigKeys.AuthExpiringDuration)
  }

  /** Unique index on the token and the TTL index that lets the database remove expired entries. */
  async createIndexes(): Promise<void> {
    if (this.useDatabase) {
      await this.collection.createIndex({ [TokenCacheKeys.token]: 1 }, { unique: true })
      await this.collection.createIndex({ [TokenCacheKeys.validTo]: 1 }, { expireAfterSeconds: 1 })
    }
  }

  private memoryGet(token: string): UserInformation | undefined {
    const entry = this.memory.get(token)
    if (!entry) {
      return undefined
    }
    if (entry.expiresAt <= this.now()) {
      this.memory.delete(token)
      return undefined
    }
    return entry.user
  }

  private memoryPut(token: string, user: UserInformation): void {
    this.memory.set(token, { user, expiresAt: this.now() + this.memoryDuration })
  }

  private evictExpired(): void {
    const now = this.now()
    for (const [token, entry] of this.memory) {
      if (entry.expiresAt <= now) {
        this.memory.delete(token)
      }
    }
  }

  /** The user of a valid token, `undefined` for an unknown, expired, revoked or superseded token. */
  async validateToken(token: string): Promise<UserInformation | undefined> {
    if (await this.isSuperseded(token)) {
      return undefined
    }
    const cached = this.memoryGet(token)
    if (cached || !this.useDatabase) {
      return cached
    }
    const entry = await this.collection.findOne(tokenFilter(token))
    if (!entry) {
      return undefined
    }
    const validTo = entry[TokenCacheKeys.validTo] instanceof Date ? (entry[TokenCacheKeys.validTo] as Date).getTime() : 0
    if (validTo <= this.now()) {
      await this.collection.deleteOne({ [TokenCacheKeys.token]: entry[TokenCacheKeys.token] })
      return undefined
    }
    const user = await this.findUser(String(entry[TokenCacheKeys.userId]))
    if (user) {
      this.memoryPut(token, user)
    }
    return user
  }

  private async isSuperseded(token: string): Promise<boolean> {
    const revokeAt = this.superseded.get(token)
    if (revokeAt === undefined) {
      return false
    }
    if (this.now() >= revokeAt) {
      await this.invalidateToken(token)
      return true
    }
    return false
  }

  /** The token stays valid for the grace period (requests on the way, concurrent clients) and is invalid afterwards. */
  async supersede(token: string, graceMillis: number): Promise<void> {
    const now = this.now()
    const revokeAt = now + graceMillis
    // tokens that are never presented again would stay in the map; they are invalidated, otherwise they would be valid again
    for (const [supersededToken, end] of [...this.superseded]) {
      if (end <= now) {
        await this.invalidateToken(supersededToken)
      }
    }
    this.superseded.set(token, Math.min(this.superseded.get(token) ?? revokeAt, revokeAt))
    if (this.useDatabase) {
      // the other instances read the token from the database when their memory copy is gone
      const end = new Date(revokeAt)
      await this.collection.updateOne(
        { ...tokenFilter(token), [TokenCacheKeys.validTo]: { $gt: end } },
        { $set: { [TokenCacheKeys.validTo]: end } },
      )
    }
  }

  async invalidateToken(token: string): Promise<void> {
    this.superseded.delete(token)
    this.memory.delete(token)
    await this.collection.deleteMany(tokenFilter(token))
  }

  /** Revokes the tokens of a user (password changed, user deleted). `keep` stays valid, so a user who changes the own password stays logged in. */
  async invalidateUserTokens(userId: string, keep?: string): Promise<void> {
    for (const token of this.tokensOfUser(userId)) {
      if (token !== keep) {
        await this.invalidateToken(token)
      }
    }
    if (this.useDatabase) {
      const filter = keep
        ? { [TokenCacheKeys.userId]: userId, [TokenCacheKeys.token]: { $nin: storedTokenValues(keep) } }
        : { [TokenCacheKeys.userId]: userId }
      await this.collection.deleteMany(filter)
    }
  }

  /** A token holds a copy of its user (roles, api key) from the login; it is replaced when the user is changed. */
  refreshUserTokens(user: UserInformation): void {
    for (const token of this.tokensOfUser(user.userId)) {
      this.memoryPut(token, user)
    }
  }

  private tokensOfUser(userId: string): string[] {
    this.evictExpired()
    return [...this.memory].filter(([, entry]) => entry.user.userId === userId).map(([token]) => token)
  }

  async saveToken(token: string, user: UserInformation): Promise<void> {
    this.memoryPut(token, user)
    if (this.useDatabase) {
      await this.collection.insertOne({
        [TokenCacheKeys.token]: hashToken(token),
        [TokenCacheKeys.userId]: user.userId,
        [TokenCacheKeys.validTo]: new Date(this.now() + this.config.number(ConfigKeys.AuthExpiringDuration)),
      })
    }
  }

  /** Removes the expired entries of the database (the job `CleanUpTokenJob`; the TTL index does the same). */
  async cleanUp(): Promise<number> {
    this.evictExpired()
    if (!this.useDatabase) {
      return 0
    }
    const result = await this.collection.deleteMany({ [TokenCacheKeys.validTo]: { $lt: new Date(this.now()) } })
    return result.deletedCount
  }
}
