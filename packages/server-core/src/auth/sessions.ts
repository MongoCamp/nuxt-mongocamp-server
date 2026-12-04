import { createHash, randomBytes } from 'node:crypto'
import type { Collection } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import type { ConfigStore } from '../config/store'
import type { MongocampDatabase } from '../database'

/**
 * Opt-in sessions with rotating refresh tokens (3.0.0, plan 12 phase 23, `AUTH_SESSIONS=true`). The login keeps answering an access token
 * as before (JWT, `AUTH_EXPIRING_DURATION`); with sessions it also answers a refresh token (and sets it as an httpOnly cookie):
 *
 * - one document per login in `<AUTH_PREFIX>sessions` holds the SHA-256 of the current refresh token, never the token;
 * - `POST /auth/refresh-token` exchanges it for a new access token and a new refresh token (rotation);
 * - presenting a refresh token that was already exchanged is a reuse (a stolen copy): the session and its access tokens are revoked. The
 *   immediately previous token within `AUTH_REFRESH_GRACE_DURATION` is no reuse (two tabs that share the cookie refresh at once): it
 *   gets a new access token, the refresh token stays the one of the other request;
 * - a user lists and revokes its sessions; a revoked session ends its access tokens (other instances: within the 5 minutes of their
 *   memory copy of a token).
 *
 * Off (default), nothing of this exists: login, JWT expiry and `/auth/token/refresh` behave as in 2.x.
 */

export const SessionsCollection = 'sessions'
export const RefreshCookie = 'mongocamp_refresh'
/** How many replaced refresh tokens a session remembers for the reuse detection. */
const RememberedHashes = 20

export interface SessionDocument {
  _id: string
  userId: string
  createdAt: Date
  lastUsedAt: Date
  expiresAt: Date
  userAgent?: string
  ip?: string
  revokedAt?: Date
  /** The SHA-256 of the current refresh token. */
  refreshHash: string
  /** The hashes of the exchanged refresh tokens (newest last), for the reuse detection. */
  previousHashes: string[]
  /** When the last exchange happened (the grace for the previous token). */
  rotatedAt?: Date
}

/** A session as the API answers it. */
export interface SessionInfo {
  id: string
  createdAt: string
  lastUsedAt: string
  expiresAt: string
  userAgent?: string
  ip?: string
  /** The session of the token of this request. */
  current: boolean
}

export type RotateResult
  = | { kind: 'rotated', session: SessionDocument, refreshToken: string }
  /** The previous token within the grace: a new access token, no new refresh token. */
    | { kind: 'grace', session: SessionDocument }
  /** A token that was already exchanged: the session is revoked now. */
    | { kind: 'reuse', session: SessionDocument }

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function newRefreshToken(): string {
  return randomBytes(32).toString('base64url')
}

export class SessionStore {
  constructor(private readonly database: MongocampDatabase, private readonly config: ConfigStore, private readonly now: () => number = Date.now) {}

  get enabled(): boolean {
    return this.config.boolean(ConfigKeys.AuthSessions)
  }

  get collection(): Collection<SessionDocument> {
    return this.database.db().collection<SessionDocument>(this.database.internalCollectionName(SessionsCollection))
  }

  get duration(): number {
    return this.config.number(ConfigKeys.AuthSessionDuration)
  }

  async createIndexes(): Promise<void> {
    await this.collection.createIndex({ refreshHash: 1 }, { unique: true })
    await this.collection.createIndex({ previousHashes: 1 })
    await this.collection.createIndex({ userId: 1 })
    // expired sessions go after a day (kept a little for the reuse detection)
    await this.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 86_400 })
  }

  async create(userId: string, meta: { userAgent?: string | undefined, ip?: string | undefined }): Promise<{ session: SessionDocument, refreshToken: string }> {
    const refreshToken = newRefreshToken()
    const now = new Date(this.now())
    const session: SessionDocument = {
      _id: randomBytes(12).toString('hex'),
      userId,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: new Date(now.getTime() + this.duration),
      ...(meta.userAgent !== undefined ? { userAgent: meta.userAgent.slice(0, 256) } : {}),
      ...(meta.ip !== undefined ? { ip: meta.ip } : {}),
      refreshHash: hashRefreshToken(refreshToken),
      previousHashes: [],
    }
    await this.collection.insertOne(session)
    return { session, refreshToken }
  }

  /** Exchanges a refresh token; undefined for an unknown, expired or revoked one. */
  async rotate(refreshToken: string): Promise<RotateResult | undefined> {
    const hash = hashRefreshToken(refreshToken)
    const now = new Date(this.now())
    const next = newRefreshToken()
    const rotated = await this.collection.findOneAndUpdate(
      { refreshHash: hash, revokedAt: { $exists: false }, expiresAt: { $gt: now } },
      { $set: { refreshHash: hashRefreshToken(next), lastUsedAt: now, rotatedAt: now }, $push: { previousHashes: { $each: [hash], $slice: -RememberedHashes } } },
      { returnDocument: 'after' },
    )
    if (rotated !== null) {
      return { kind: 'rotated', session: rotated, refreshToken: next }
    }
    const used = await this.collection.findOne({ previousHashes: hash })
    if (used === null || used.revokedAt !== undefined || used.expiresAt.getTime() <= now.getTime()) {
      return undefined
    }
    const grace = this.config.number(ConfigKeys.AuthRefreshGraceDuration)
    if (used.previousHashes.at(-1) === hash && used.rotatedAt !== undefined && now.getTime() - used.rotatedAt.getTime() <= grace) {
      return { kind: 'grace', session: used }
    }
    await this.collection.updateOne({ _id: used._id }, { $set: { revokedAt: now } })
    return { kind: 'reuse', session: used }
  }

  async active(userId: string): Promise<SessionDocument[]> {
    return this.collection.find({ userId, revokedAt: { $exists: false }, expiresAt: { $gt: new Date(this.now()) } }).sort({ lastUsedAt: -1 }).toArray()
  }

  /** Revokes one session of the user; false when it has none with this id. */
  async revoke(userId: string, id: string): Promise<boolean> {
    const result = await this.collection.updateOne({ _id: id, userId, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date(this.now()) } })
    return result.matchedCount === 1
  }

  /** Revokes every session of a user (logout everywhere, a new password, a disabled or deleted user); answers their ids. */
  async revokeAll(userId: string, keep?: string): Promise<string[]> {
    const ids = (await this.active(userId)).map(session => session._id).filter(id => id !== keep)
    if (ids.length > 0) {
      await this.collection.updateMany({ _id: { $in: ids } }, { $set: { revokedAt: new Date(this.now()) } })
    }
    return ids
  }

  async isActive(id: string): Promise<boolean> {
    return (await this.collection.countDocuments({ _id: id, revokedAt: { $exists: false }, expiresAt: { $gt: new Date(this.now()) } }, { limit: 1 })) > 0
  }
}

export function sessionInfo(session: SessionDocument, currentId: string | undefined): SessionInfo {
  return {
    id: session._id,
    createdAt: session.createdAt.toISOString(),
    lastUsedAt: session.lastUsedAt.toISOString(),
    expiresAt: session.expiresAt.toISOString(),
    ...(session.userAgent !== undefined ? { userAgent: session.userAgent } : {}),
    ...(session.ip !== undefined ? { ip: session.ip } : {}),
    current: session._id === currentId,
  }
}

/** The refresh token cookie: httpOnly, SameSite=Strict, for the auth routes only; `Secure` on https. */
export function refreshCookie(request: Request, value: string, maxAgeSeconds: number): string {
  const url = new URL(request.url)
  // the path the API is served at (the embedded server of the Nuxt module and proxies set x-forwarded-prefix); plain path characters only
  const forwarded = request.headers.get('x-forwarded-prefix')?.trim() ?? ''
  const prefix = /^\/[\w\-/]*$/.test(forwarded) ? forwarded.replace(/\/+$/, '') : ''
  const path = prefix + url.pathname.replace(/\/auth\/[^/]*(?:\/.*)?$/, '/auth')
  const secure = url.protocol === 'https:' || request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https'
  return `${RefreshCookie}=${value}; Path=${path}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`
}

/**
 * Where a client keeps its refresh token: a browser in the httpOnly cookie only — a script on the page (XSS) must not get it from an
 * answer —, a client without cookies asks for it in the body with the header `x-mongocamp-refresh-token: body` (and sends it back in
 * the body of the refresh).
 */
export const RefreshTokenHeader = 'x-mongocamp-refresh-token'

export function wantsRefreshTokenInBody(request: Request): boolean {
  return request.headers.get(RefreshTokenHeader)?.trim().toLowerCase() === 'body'
}

/** The refresh token of a request: the body field `refreshToken` (`fromBody`), else the cookie. */
export function refreshTokenOf(request: Request, body: unknown): { token: string, fromBody: boolean } | undefined {
  const fromBody = body !== null && typeof body === 'object' ? (body as { refreshToken?: unknown }).refreshToken : undefined
  if (typeof fromBody === 'string' && fromBody !== '') {
    return { token: fromBody, fromBody: true }
  }
  const cookie = request.headers.get('cookie') ?? ''
  for (const part of cookie.split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name === RefreshCookie && value.length > 0) {
      return { token: value.join('='), fromBody: false }
    }
  }
  return undefined
}
