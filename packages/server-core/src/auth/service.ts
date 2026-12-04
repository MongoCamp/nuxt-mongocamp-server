import type { MongocampLogger } from '../logger'
import { consoleLogger } from '../logger'
import { createHash } from 'node:crypto'
import { instantString } from '../bson/iso-instant'
import { ConfigKeys } from '../config/definitions'
import type { ConfigStore } from '../config/store'
import type { VersionInfo } from '../context'
import type { MongocampDatabase } from '../database'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import type { AuthHolder } from './holder'
import { AuthErrors, createAuthHolder, findUser, MongoAuthHolder } from './holder'
import { encodeToken } from './jwt'
import type { UserInformation, UserProfile } from './model'
import { AuthorizedUser, toUserProfile } from './model'
import { hashPassword, verifyNothing, verifyPassword } from './password'
import type { AuthFlows } from './flows/flows'
import { requireVerifiedEmail } from './flows/flows'
import { SessionStore } from './sessions'
import { TokenCache } from './token-cache'
import type { RateLimiter } from '../http/rate-limit'

export interface Credentials {
  bearer?: string
  basic?: { username: string, password?: string }
  apiKey?: string
}

export interface LoginResult {
  authToken: string
  userProfile: UserProfile
  expirationDate: string
}

export const ApiKeyHeader = 'X-AUTH-APIKEY'

/**
 * The header with the id of the user an administrator acts for (2.7.0): a trusted backend (e.g. the server routes of an application with
 * the api key of an administrator) writes and reads documents as its user, so owner, timestamps, versioned and audit see that user. The
 * rights stay the administrator's. Refused (403) for every caller that is no administrator, 401 for a user that does not exist.
 */
export const ActAsHeader = 'X-AUTH-ACT-AS'
/** 2.8.0: an administrator's write keeps the `updatedAt` / `updatedBy` it sends where `timestamps.preserveOnUpdate` allows it. */
export const KeepTimestampsHeader = 'X-MONGOCAMP-KEEP-TIMESTAMPS'

/** Reads the credentials of a request from the `Authorization` (Bearer or Basic) and the `X-AUTH-APIKEY` header. */
export function readCredentials(request: Request): Credentials {
  const credentials: Credentials = {}
  const authorization = request.headers.get('authorization')?.trim()
  if (authorization) {
    const [scheme, ...rest] = authorization.split(/\s+/)
    const value = rest.join(' ')
    if (scheme?.toLowerCase() === 'bearer') {
      credentials.bearer = value
    }
    else if (scheme?.toLowerCase() === 'basic') {
      const decoded = Buffer.from(value, 'base64').toString('utf8')
      const separator = decoded.indexOf(':')
      credentials.basic = separator < 0
        ? { username: decoded }
        : { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) }
    }
  }
  const apiKey = request.headers.get(ApiKeyHeader)
  if (apiKey !== null) {
    credentials.apiKey = apiKey
  }
  return credentials
}

/** How long a verified Basic-auth password is remembered, so that the slow hash is not paid on every request. */
export const BasicAuthCacheMillis = 60_000
const BasicAuthCacheEntries = 1000

/** A login answer with the refresh token of a session (3.0.0, `AUTH_SESSIONS`). */
export type SessionLoginResult = LoginResult & { refreshToken?: string, refreshExpirationDate?: string, sessionId?: string }

/** 3.0.0 (plan 12 phase 22): a disabled user (`disabled: true`) neither logs in nor sends requests (absent: enabled). */
export function requireEnabled(user: UserInformation): UserInformation {
  if (user.disabled === true) {
    throw new MongocampError('the user is disabled', 401, ErrorCodes.userDisabled)
  }
  return user
}

export class AuthService {
  readonly holder: AuthHolder
  readonly tokens: TokenCache
  /** 3.0.0: opt-in sessions with rotating refresh tokens (`AUTH_SESSIONS`). */
  readonly sessions: SessionStore
  /** 3.0.0: registration, verification, password reset (`AUTH_REGISTRATION`, `AUTH_PASSWORD_RESET`); set by the server when one is on. */
  flows: AuthFlows | undefined
  /** Key: SHA-256 of user and password; value: the stored hash that was verified, valid while the user still has it. */
  private readonly basicCache = new Map<string, { hash: string, expires: number }>()
  /** The limit of failed logins (2.11.0), set by the server. */
  limiter: RateLimiter | undefined
  /** The user of a request once it is authenticated, for the fields of its wide event (`userOf`). */
  private readonly requestUsers = new WeakMap<Request, string>()

  constructor(database: MongocampDatabase, private readonly config: ConfigStore, private readonly version: VersionInfo) {
    this.holder = createAuthHolder(database, config)
    this.tokens = new TokenCache(database, config, userId => this.holder.findUserOption(userId))
    this.sessions = new SessionStore(database, config)
  }

  /** `AUTH_PREFIX`: a `*` grant does not reach the internal collections and buckets with it (3.0.0). */
  get internalPrefix(): string {
    return this.config.string(ConfigKeys.AuthPrefix)
  }

  async initialize(logger: MongocampLogger = consoleLogger): Promise<void> {
    if (this.holder instanceof MongoAuthHolder) {
      await this.holder.createIndicesAndInitData(message => logger.info(message), message => logger.warn(message))
    }
    await this.tokens.createIndexes()
    if (this.sessions.enabled) {
      await this.sessions.createIndexes()
    }
  }

  /** The users and roles in the database, for the routes that change them (only with `AUTH_HANDLER=mongo`). */
  get mongoHolder(): MongoAuthHolder | undefined {
    return this.holder instanceof MongoAuthHolder ? this.holder : undefined
  }

  get bearerEnabled(): boolean {
    return this.config.boolean(ConfigKeys.AuthBearer)
  }

  /**
   * The user of a request (`AuthHolder.findUserInformationByLoginRequest`). The enabled methods (`AUTH_BEARER`, `AUTH_BASIC`,
   * `AUTH_TOKEN`) are tried in this order: bearer token, basic auth, api key. Without valid credentials: 401 "user not authorized".
   */
  async authenticateUser(credentials: Credentials, address?: string): Promise<UserInformation> {
    const user = requireEnabled(await this.credentialUser(credentials, address))
    // 3.0.0: AUTH_REQUIRE_VERIFIED_EMAIL also for Basic auth and api keys
    if (credentials.bearer === undefined) {
      requireVerifiedEmail(this.config, user)
    }
    return user
  }

  private async credentialUser(credentials: Credentials, address?: string): Promise<UserInformation> {
    const bearer = this.config.boolean(ConfigKeys.AuthBearer)
    const basic = this.config.boolean(ConfigKeys.AuthBasic)
    const token = this.config.boolean(ConfigKeys.AuthToken)
    if (!bearer && !basic && !token) {
      throw new MongocampError('not expected setting', 500)
    }
    if (bearer && credentials.bearer !== undefined) {
      const user = await this.tokens.validateToken(credentials.bearer)
      if (!user) {
        throw MongocampError.unauthorized()
      }
      return user
    }
    if (basic && credentials.basic) {
      return this.verifyCredentials(credentials.basic.username, credentials.basic.password ?? 'not_set', true, address)
    }
    if (token && credentials.apiKey !== undefined) {
      if (credentials.apiKey.trim() === '') {
        throw MongocampError.unauthorized()
      }
      const user = await this.holder.findUserByApiKeyOption(credentials.apiKey)
      if (!user) {
        throw AuthErrors.apiKey()
      }
      return user
    }
    throw MongocampError.unauthorized()
  }

  /** The logged in user of a request with the current roles. */
  /** A user by id with its roles (2.4.0, the server collection acting for a user); 401 for a user that does not exist. */
  async authorizedUser(userId: string): Promise<AuthorizedUser> {
    const user = await this.holder.findUserOption(userId)
    if (user === undefined) {
      throw MongocampError.unauthorized(`the user ${userId} does not exist`)
    }
    return new AuthorizedUser(user, await this.holder.findRoles(user.roles), undefined, false, this.internalPrefix)
  }

  async authenticate(request: Request): Promise<AuthorizedUser> {
    const credentials = readCredentials(request)
    const user = await this.authenticateUser(credentials, credentials.basic !== undefined ? this.limiter?.address(request) : undefined)
    this.requestUsers.set(request, user.userId)
    // 3.0.0: the request limit of a user counts only verified credentials
    await this.limiter?.checkUser(user.userId)
    const roles = await this.holder.findRoles(user.roles)
    const keep = request.headers.get(KeepTimestampsHeader)?.trim().toLowerCase() === 'true'
    const plain = new AuthorizedUser(user, roles, undefined, false, this.internalPrefix)
    const authorized = keep ? plain.keepingTimestamps() : plain
    const actAs = request.headers.get(ActAsHeader)?.trim()
    if (actAs === undefined || actAs === '') {
      return authorized
    }
    if (!authorized.isAdmin) {
      throw this.grantDenied(`only an administrator can act for another user (${ActAsHeader})`)
    }
    return authorized.actingAs(await this.authorizedUser(actAs))
  }

  /** The id of the user a request was authenticated as, `undefined` before (or without) the authentication. */
  userOf(request: Request): string | undefined {
    return this.requestUsers.get(request)
  }

  /** The error for a logged in user without the grant for a request; the status is `AUTH_GRANT_DENIED_STATUS` (403) or 401. */
  grantDenied(message: string): MongocampError {
    // 401 only when configured; any other value is the default 403 (2.1.0)
    const status = this.config.number(ConfigKeys.AuthGrantDeniedStatus) === 401 ? 401 : 403
    return new MongocampError(message, status, ErrorCodes.unauthorizedUser)
  }

  async requireAdmin(request: Request): Promise<AuthorizedUser> {
    const user = await this.authenticate(request)
    if (!user.isAdmin) {
      throw this.grantDenied('user not authorized for request')
    }
    return user
  }

  async requireCollection(request: Request, collection: string, right: 'read' | 'write' | 'administrate'): Promise<AuthorizedUser> {
    const user = await this.authenticate(request)
    this.requireRight(user, collection, right)
    return user
  }

  /** The grant of an authenticated user for a collection (the routes and the document service, 2.4.0). */
  requireRight(user: AuthorizedUser, collection: string, right: 'read' | 'write' | 'administrate'): void {
    const allowed = right === 'read' ? user.canRead(collection) : right === 'write' ? user.canWrite(collection) : user.canAdministrate(collection)
    if (!allowed) {
      throw this.grantDenied('user not authorized for collection')
    }
  }

  async requireBucket(request: Request, bucket: string, right: 'read' | 'write' | 'administrate'): Promise<AuthorizedUser> {
    const user = await this.authenticate(request)
    if (!user.hasBucketRight(bucket, right)) {
      throw this.grantDenied('user not authorized for bucket')
    }
    return user
  }

  async profileOf(user: UserInformation): Promise<UserProfile> {
    return toUserProfile(user, await this.holder.findRoles(user.roles))
  }

  /** A new token for the user (`AuthHolder.generateLoginResult`), valid for `AUTH_EXPIRING_DURATION`. */
  async generateLoginResult(user: UserInformation, sessionId?: string): Promise<LoginResult> {
    const profile = await this.profileOf(user)
    const expirationDate = new Date(Date.now() + this.config.number(ConfigKeys.AuthExpiringDuration))
    const authToken = encodeToken(
      { user: profile.user, isAdmin: profile.isAdmin, expiresAt: expirationDate, issuer: `${this.version.name}/${this.version.version}` },
      this.config.string(ConfigKeys.AuthSecret),
    )
    await this.tokens.saveToken(authToken, user, sessionId)
    return { authToken, userProfile: profile, expirationDate: instantString(expirationDate) }
  }

  /** `address` (2.11.0): the client address for the limit of failed logins. */
  async login(userId: string, password: string, address?: string, meta: { userAgent?: string | undefined } = {}): Promise<SessionLoginResult> {
    const user = requireEnabled(await this.verifyCredentials(userId, password, false, address))
    requireVerifiedEmail(this.config, user)
    return this.startLogin(user, { ...meta, ip: address })
  }

  /**
   * The answer of a login after the user is verified (password, and 3.0.0 the other flows): the last login is recorded and, with
   * `AUTH_SESSIONS`, a session with a refresh token is opened.
   */
  async startLogin(user: UserInformation, meta: { userAgent?: string | undefined, ip?: string | undefined } = {}): Promise<SessionLoginResult> {
    // 3.0.0: the time of the last login (users of the database)
    await this.mongoHolder?.touchLogin(user.userId)
    if (!this.sessions.enabled) {
      return this.generateLoginResult(user)
    }
    const { session, refreshToken } = await this.sessions.create(user.userId, meta)
    const result = await this.generateLoginResult(user, session._id)
    return { ...result, refreshToken, refreshExpirationDate: instantString(session.expiresAt), sessionId: session._id }
  }

  /**
   * 3.0.0: a new access token for a refresh token (`AUTH_SESSIONS`); 401 for an unknown, expired or revoked one, and for a reused one
   * (the session and its access tokens are revoked then). A disabled user cannot refresh.
   */
  async refreshSession(refreshToken: string): Promise<SessionLoginResult> {
    const result = await this.sessions.rotate(refreshToken)
    if (result === undefined) {
      throw MongocampError.unauthorized('the refresh token is not valid')
    }
    if (result.kind === 'reuse') {
      await this.tokens.invalidateSessionTokens([result.session._id])
      throw new MongocampError('the refresh token was used before: the session is revoked', 401, ErrorCodes.refreshTokenReused)
    }
    const user = await this.holder.findUserOption(result.session.userId)
    if (user === undefined || user.disabled === true) {
      await this.revokeSessions(result.session.userId)
      throw user === undefined ? MongocampError.unauthorized() : new MongocampError('the user is disabled', 401, ErrorCodes.userDisabled)
    }
    const login = await this.generateLoginResult(user, result.session._id)
    return {
      ...login,
      ...(result.kind === 'rotated' ? { refreshToken: result.refreshToken } : {}),
      refreshExpirationDate: instantString(result.session.expiresAt),
      sessionId: result.session._id,
    }
  }

  /** 3.0.0: ends every session of a user and their access tokens (a new password, a disabled or deleted user, logout everywhere). */
  async revokeSessions(userId: string, keep?: string): Promise<void> {
    if (this.sessions.enabled) {
      await this.tokens.invalidateSessionTokens(await this.sessions.revokeAll(userId, keep))
    }
  }

  /**
   * The user with this password; 401 "user or password does not exists" otherwise. A correct password with a hash of the old format
   * (SHA-256 of the Scala server) is stored again with a salted hash (2.0.0). With `cache` (Basic auth) a verified password is remembered
   * for `BasicAuthCacheMillis` as long as the stored hash does not change (a new password or a deleted user count at once).
   */
  async verifyCredentials(userId: string, password: string, cache: boolean, address?: string): Promise<UserInformation> {
    // 2.11.0: RATE_LIMIT_LOGIN counts the failures per user and address
    return this.limiter !== undefined ? this.limiter.guardLogin(userId, address, () => this.checkPassword(userId, password, cache)) : this.checkPassword(userId, password, cache)
  }

  private async checkPassword(userId: string, password: string, cache: boolean): Promise<UserInformation> {
    const user = await this.holder.findUserOption(userId)
    if (!user) {
      await verifyNothing(password)
      throw AuthErrors.userOrPassword()
    }
    const key = cache ? createHash('sha256').update(`${user.userId}\u0000${password}`, 'utf8').digest('base64') : ''
    const cached = cache ? this.basicCache.get(key) : undefined
    if (cached && cached.hash === user.password && cached.expires > Date.now()) {
      return user
    }
    const { valid, upgrade } = await verifyPassword(password, user.password)
    if (!valid) {
      throw AuthErrors.userOrPassword()
    }
    let hash = user.password
    // the users of the configuration (AUTH_HANDLER=static) cannot be stored again
    if (upgrade && this.holder.kind === 'mongo') {
      hash = await hashPassword(password)
      await this.holder.upgradePassword(user.userId, user.password, hash)
    }
    if (cache) {
      if (this.basicCache.size >= BasicAuthCacheEntries) {
        this.basicCache.delete(this.basicCache.keys().next().value!)
      }
      this.basicCache.set(key, { hash, expires: Date.now() + BasicAuthCacheMillis })
    }
    return { ...user, password: hash }
  }

  /** A new token; the bearer token of the call stays valid for `AUTH_REFRESH_GRACE_DURATION` and is invalid afterwards. */
  async refresh(user: UserInformation, bearer: string | undefined): Promise<LoginResult> {
    const result = await this.generateLoginResult(await findUser(this.holder, user.userId))
    // only a known token is superseded (a call with basic auth or an api key has no bearer token), so unknown values cannot fill the cache
    if (bearer !== undefined && bearer !== result.authToken && await this.tokens.validateToken(bearer)) {
      await this.tokens.supersede(bearer, this.config.number(ConfigKeys.AuthRefreshGraceDuration))
    }
    return result
  }
}
