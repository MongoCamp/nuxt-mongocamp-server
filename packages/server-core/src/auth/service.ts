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
import { AuthorizedUser, encryptPassword, toUserProfile } from './model'
import { TokenCache } from './token-cache'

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

export class AuthService {
  readonly holder: AuthHolder
  readonly tokens: TokenCache

  constructor(private readonly database: MongocampDatabase, private readonly config: ConfigStore, private readonly version: VersionInfo) {
    this.holder = createAuthHolder(database, config)
    this.tokens = new TokenCache(database, config, userId => this.holder.findUserOption(userId))
  }

  async initialize(): Promise<void> {
    if (this.holder instanceof MongoAuthHolder) {
      await this.holder.createIndicesAndInitData()
    }
    await this.tokens.createIndexes()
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
  async authenticateUser(credentials: Credentials): Promise<UserInformation> {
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
      return this.holder.findUserWithPassword(credentials.basic.username, encryptPassword(credentials.basic.password ?? 'not_set'))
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
  async authenticate(request: Request): Promise<AuthorizedUser> {
    const user = await this.authenticateUser(readCredentials(request))
    return new AuthorizedUser(user, await this.holder.findRoles(user.roles))
  }

  /** The error for a logged in user without the grant for a request; the status is `AUTH_GRANT_DENIED_STATUS` (403) or 401. */
  grantDenied(message: string): MongocampError {
    const status = this.config.number(ConfigKeys.AuthGrantDeniedStatus) === 403 ? 403 : 401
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
    const allowed = right === 'read' ? user.canRead(collection) : right === 'write' ? user.canWrite(collection) : user.canAdministrate(collection)
    if (!allowed) {
      throw this.grantDenied('user not authorized for collection')
    }
    return user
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
  async generateLoginResult(user: UserInformation): Promise<LoginResult> {
    const profile = await this.profileOf(user)
    const expirationDate = new Date(Date.now() + this.config.number(ConfigKeys.AuthExpiringDuration))
    const authToken = encodeToken(
      { user: profile.user, isAdmin: profile.isAdmin, expiresAt: expirationDate, issuer: `${this.version.name}/${this.version.version}` },
      this.config.string(ConfigKeys.AuthSecret),
    )
    await this.tokens.saveToken(authToken, user)
    return { authToken, userProfile: profile, expirationDate: instantString(expirationDate) }
  }

  async login(userId: string, password: string): Promise<LoginResult> {
    return this.generateLoginResult(await this.holder.findUserWithPassword(userId, encryptPassword(password)))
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
