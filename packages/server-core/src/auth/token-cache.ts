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

export const TokenCacheKeys = { token: 'token', validTo: 'validTo', userId: 'userId', sessionId: 'sessionId' } as const

/** The database holds the SHA-256 of a token, not the token: whoever can read the collection cannot use the tokens. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

// 2.0.0: only the hash; entries that hold the token itself (Scala server, before 1.9.2) are not found anymore
function tokenFilter(token: string) {
  return { [TokenCacheKeys.token]: hashToken(token) }
}

interface MemoryEntry {
  user: UserInformation
  expiresAt: number
  /** The session of the token (3.0.0, `AUTH_SESSIONS`). */
  sessionId?: string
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

  /** The session of a token stays when its user is replaced (`refreshUserTokens`). */
  private memoryPut(token: string, user: UserInformation, sessionId: string | undefined = this.memory.get(token)?.sessionId): void {
    this.memory.set(token, { user, expiresAt: this.now() + this.memoryDuration, ...(sessionId !== undefined ? { sessionId } : {}) })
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
      this.memoryPut(token, user, typeof entry[TokenCacheKeys.sessionId] === 'string' ? entry[TokenCacheKeys.sessionId] as string : undefined)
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
        ? { [TokenCacheKeys.userId]: userId, [TokenCacheKeys.token]: { $ne: hashToken(keep) } }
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

  async saveToken(token: string, user: UserInformation, sessionId?: string): Promise<void> {
    this.memoryPut(token, user, sessionId)
    if (this.useDatabase) {
      await this.collection.insertOne({
        [TokenCacheKeys.token]: hashToken(token),
        [TokenCacheKeys.userId]: user.userId,
        ...(sessionId !== undefined ? { [TokenCacheKeys.sessionId]: sessionId } : {}),
        [TokenCacheKeys.validTo]: new Date(this.now() + this.config.number(ConfigKeys.AuthExpiringDuration)),
      })
    }
  }

  /** 3.0.0: the session of a valid token (`AUTH_SESSIONS`), undefined for a token without one. */
  async sessionOf(token: string): Promise<string | undefined> {
    const cached = this.memory.get(token)
    if (cached !== undefined) {
      return cached.sessionId
    }
    if (!this.useDatabase) {
      return undefined
    }
    const entry = await this.collection.findOne(tokenFilter(token))
    return typeof entry?.[TokenCacheKeys.sessionId] === 'string' ? entry[TokenCacheKeys.sessionId] as string : undefined
  }

  /** 3.0.0: revokes the access tokens of sessions (a revoked session or a reused refresh token). */
  async invalidateSessionTokens(sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) {
      return
    }
    for (const [token, entry] of [...this.memory]) {
      if (entry.sessionId !== undefined && sessionIds.includes(entry.sessionId)) {
        await this.invalidateToken(token)
      }
    }
    if (this.useDatabase) {
      await this.collection.deleteMany({ [TokenCacheKeys.sessionId]: { $in: sessionIds } })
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
