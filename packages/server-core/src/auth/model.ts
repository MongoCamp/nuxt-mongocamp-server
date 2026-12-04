/** Users, roles and grants (`model/auth/*.scala`), in the document shape of the users and roles collections. */

export const GrantTypes = {
  collection: 'COLLECTION',
  bucket: 'BUCKET',
  bucketMeta: 'BUCKET_META',
} as const

/** The name of a grant for every collection or bucket. */
export const AllNames = '*'

/** The suffix of the meta collection of a GridFS bucket. */
export const BucketCollectionSuffix = '.files'

export interface Grant {
  name: string
  read: boolean
  write: boolean
  administrate: boolean
  grantType: string
}

export interface Role {
  name: string
  isAdmin: boolean
  collectionGrants: Grant[]
}

/** A login of another provider (3.0.0, prepared for a later OAuth / OIDC feature): the provider id and the subject it gives the user. */
export interface Identity {
  provider: string
  subject: string
  email?: string
}

export interface UserInformation {
  userId: string
  /** The stored hash of the password (`auth/password.ts`: `scrypt$...`, or the SHA-256 hex of the Scala server). */
  password: string
  apiKey: string | null
  roles: string[]
  // 3.0.0 (plan 12 phase 22): optional fields for the auth flows; a user without them works as in 2.x (no data migration)
  /** Unique (case-insensitive, stored in lower case) among the users that have one. */
  email?: string
  emailVerified?: boolean
  displayName?: string
  /** Linked logins of other providers (OAuth / OIDC); `provider` + `subject` unique among the users. */
  identities?: Identity[]
  /** The state of two-factor login (TOTP); secrets stay on the server. */
  mfa?: Record<string, unknown>
  /** `true`: no login and no request with a token, Basic auth or api key (absent: enabled). */
  disabled?: boolean
  lastLoginAt?: Date
}

export interface UserProfile {
  user: string
  isAdmin: boolean
  apiKey: string | null
  roles: string[]
  grants: Grant[]
  // 3.0.0: the optional fields of the user, when it has them
  email?: string
  emailVerified?: boolean
  displayName?: string
  identities?: Identity[]
  disabled?: boolean
  lastLoginAt?: string
  /** Two-factor login is set up (the secret is never answered). */
  mfaEnabled?: boolean
}

export interface CollectionPermission {
  name: string
  read: boolean
  write: boolean
  administrate: boolean
}

function equalsIgnoreCase(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

/** The grants of the roles of a user, merged per name and type (a right is given if one role gives it), sorted by name and type. */
export function mergeGrants(roles: Role[]): Grant[] {
  const merged = new Map<string, Grant>()
  for (const grant of roles.flatMap(role => role.collectionGrants)) {
    const key = `${grant.name}\u0000${grant.grantType}`
    const existing = merged.get(key)
    merged.set(key, existing
      ? {
          ...existing,
          read: existing.read || grant.read,
          write: existing.write || grant.write,
          administrate: existing.administrate || grant.administrate,
        }
      : { ...grant })
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name) || a.grantType.localeCompare(b.grantType))
}

type Right = 'read' | 'write' | 'administrate'

/** The default `AUTH_PREFIX` of the internal collections. */
export const DefaultInternalPrefix = 'mc_'

function plainName(name: string): string {
  const separator = name.indexOf(':')
  return separator === -1 ? name : name.slice(separator + 1)
}

/**
 * A collection or bucket of the server (3.0.0, security review H5/M1): the internal `mc_*` collections and buckets (users, roles,
 * configuration, audit, backups, ...), `system.*`, the `.files` / `.chunks` collections of buckets and the `.variants` buckets of image
 * variants. A `*` grant does not reach them; only a grant that names them, or an administrator.
 */
export function isInternalName(name: string, prefix: string, kind: 'collection' | 'bucket'): boolean {
  const plain = plainName(name)
  if (plain.startsWith('system.') || (prefix !== '' && plain.startsWith(prefix))) {
    return true
  }
  return kind === 'collection' ? plain.endsWith(BucketCollectionSuffix) || plain.endsWith('.chunks') : plain.endsWith('.variants')
}

/**
 * A logged in user with the roles that were valid for the request (`UserInformation` with `getRoles`): the rights for collections
 * and buckets. Roles are read once per request.
 */
export class AuthorizedUser {
  readonly grants: Grant[]
  readonly isAdmin: boolean
  /**
   * The user an administrator acts for (2.7.0, header `X-AUTH-ACT-AS`): the rights of the request stay the administrator's, but the
   * behaviours (owner, timestamps, versioned, audit), the read scopes and the events see this user.
   */
  readonly actingFor?: AuthorizedUser
  /**
   * The request asks to keep the change fields it sends (2.8.0, header `X-MONGOCAMP-KEEP-TIMESTAMPS`); only for administrators, and only
   * on collections whose `timestamps` allow it (`preserveOnUpdate`).
   */
  readonly keepTimestamps: boolean

  constructor(readonly user: UserInformation, readonly roles: Role[], actingFor?: AuthorizedUser, keepTimestamps = false, readonly internalPrefix: string = DefaultInternalPrefix) {
    this.grants = mergeGrants(roles)
    this.isAdmin = roles.some(role => role.isAdmin)
    if (actingFor !== undefined) {
      this.actingFor = actingFor
    }
    this.keepTimestamps = keepTimestamps
  }

  get userId(): string {
    return this.user.userId
  }

  /** The user the request acts for: the one of `X-AUTH-ACT-AS`, else the logged in user itself. */
  get acting(): AuthorizedUser {
    return this.actingFor ?? this
  }

  /** This user acting for another one (2.7.0). */
  actingAs(other: AuthorizedUser): AuthorizedUser {
    return new AuthorizedUser(this.user, this.roles, other, this.keepTimestamps, this.internalPrefix)
  }

  /** This user asking to keep the sent change fields (2.8.0); has no effect for a user who is no administrator. */
  keepingTimestamps(): AuthorizedUser {
    return new AuthorizedUser(this.user, this.roles, this.actingFor, this.isAdmin, this.internalPrefix)
  }

  /** Collection grants, and the bucket meta grants as grants for the `.files` collection of the bucket. */
  get collectionGrants(): Grant[] {
    const collection = this.grants.filter(grant => equalsIgnoreCase(grant.grantType, GrantTypes.collection))
    const bucketMeta = this.grants
      .filter(grant => equalsIgnoreCase(grant.grantType, GrantTypes.bucketMeta))
      .map(grant => ({ ...grant, name: `${grant.name}${BucketCollectionSuffix}` }))
    return [...collection, ...bucketMeta]
  }

  get bucketGrants(): Grant[] {
    return this.grants.filter(grant => equalsIgnoreCase(grant.grantType, GrantTypes.bucketMeta) || equalsIgnoreCase(grant.grantType, GrantTypes.bucket))
  }

  private hasCollectionGrant(collection: string, right: Right): boolean {
    if (this.isAdmin) {
      return true
    }
    const internal = isInternalName(collection, this.internalPrefix, 'collection')
    const bucketMeta = collection.endsWith(BucketCollectionSuffix)
      && !isInternalName(collection.slice(0, -BucketCollectionSuffix.length), this.internalPrefix, 'bucket')
    return this.collectionGrants.some((grant) => {
      const isCollectionGrant = equalsIgnoreCase(grant.name, collection) || (!internal && equalsIgnoreCase(grant.name, AllNames))
      // a bucket meta grant for all buckets ("*.files") covers every bucket meta collection (3.0.0: not those of internal buckets)
      const isBucketMetaGrant = equalsIgnoreCase(grant.name, `${AllNames}${BucketCollectionSuffix}`) && bucketMeta
      return (isCollectionGrant || isBucketMetaGrant) && grant[right]
    })
  }

  canRead(collection: string): boolean {
    return this.hasCollectionGrant(collection, 'read')
  }

  canWrite(collection: string): boolean {
    return this.hasCollectionGrant(collection, 'write')
  }

  canAdministrate(collection: string): boolean {
    return this.hasCollectionGrant(collection, 'administrate')
  }

  /** The right for a bucket (`BucketBaseRoute`): admins may do everything. */
  hasBucketRight(bucket: string, right: Right): boolean {
    const internal = isInternalName(bucket, this.internalPrefix, 'bucket')
    return this.isAdmin || this.bucketGrants.some(grant => (equalsIgnoreCase(grant.name, bucket) || (!internal && equalsIgnoreCase(grant.name, AllNames))) && grant[right])
  }

  permissionsFor(collection: string): CollectionPermission {
    return { name: collection, read: this.canRead(collection), write: this.canWrite(collection), administrate: this.canAdministrate(collection) }
  }

  /** Every given collection the user may use in some way, with the resolved rights. */
  permissionsForAll(collections: string[]): CollectionPermission[] {
    return collections.map(collection => this.permissionsFor(collection)).filter(permission => permission.read || permission.write || permission.administrate)
  }

  toProfile(): UserProfile {
    return toUserProfile(this.user, this.roles)
  }
}

/** The user of the events of a request (2.7.0): the one it acts for, with the administrator who sent it as `actedBy`. */
export function actingUser(user: AuthorizedUser): { user: UserInformation, actedBy?: UserInformation } {
  return user.actingFor === undefined ? { user: user.user } : { user: user.actingFor.user, actedBy: user.user }
}

/** `actingUser` with the administrator flag of the acting user, for the interceptor payloads (owner's `adminBypass`, ...). */
export function actingIdentity(user: AuthorizedUser): { user: UserInformation, isAdmin: boolean, actedBy?: UserInformation, keepTimestamps?: true } {
  return { ...actingUser(user), isAdmin: user.acting.isAdmin, ...(user.keepTimestamps ? { keepTimestamps: true as const } : {}) }
}

export function toUserProfile(user: UserInformation, roles: Role[]): UserProfile {
  return {
    user: user.userId,
    isAdmin: roles.some(role => role.isAdmin),
    apiKey: user.apiKey ?? null,
    roles: user.roles,
    grants: mergeGrants(roles),
    ...(user.email !== undefined ? { email: user.email } : {}),
    ...(user.emailVerified !== undefined ? { emailVerified: user.emailVerified } : {}),
    ...(user.displayName !== undefined ? { displayName: user.displayName } : {}),
    ...(user.identities !== undefined ? { identities: user.identities.map(({ provider, subject, email }) => ({ provider, subject, ...(email !== undefined ? { email } : {}) })) } : {}),
    ...(user.disabled === true ? { disabled: true } : {}),
    ...(user.lastLoginAt !== undefined ? { lastLoginAt: user.lastLoginAt.toISOString() } : {}),
    ...(user.mfa !== undefined && user.mfa.totpSecretEnc !== undefined && user.mfa.confirmed === true ? { mfaEnabled: true } : {}),
  }
}

/** A user or role document of the database (or the static configuration) with defaults for missing fields. */
export function toUserInformation(document: Record<string, unknown>): UserInformation {
  return {
    userId: String(document.userId ?? ''),
    password: String(document.password ?? ''),
    // an empty key is no key (2.9.0)
    apiKey: typeof document.apiKey === 'string' && document.apiKey !== '' ? document.apiKey : null,
    roles: Array.isArray(document.roles) ? document.roles.map(String) : [],
    // 3.0.0: the optional fields, only when the document has them with the right type
    ...(typeof document.email === 'string' && document.email !== '' ? { email: document.email } : {}),
    ...(typeof document.emailVerified === 'boolean' ? { emailVerified: document.emailVerified } : {}),
    ...(typeof document.displayName === 'string' ? { displayName: document.displayName } : {}),
    ...(Array.isArray(document.identities) ? { identities: identitiesOf(document.identities) } : {}),
    ...(document.mfa !== null && typeof document.mfa === 'object' ? { mfa: document.mfa as Record<string, unknown> } : {}),
    ...(document.disabled === true ? { disabled: true } : {}),
    ...(document.lastLoginAt instanceof Date ? { lastLoginAt: document.lastLoginAt } : {}),
  }
}

function identitiesOf(values: unknown[]): Identity[] {
  return values.flatMap((value) => {
    const entry = value as Record<string, unknown> | null
    return entry !== null && typeof entry === 'object' && typeof entry.provider === 'string' && typeof entry.subject === 'string'
      ? [{ provider: entry.provider, subject: entry.subject, ...(typeof entry.email === 'string' ? { email: entry.email } : {}) }]
      : []
  })
}

export function toGrant(document: Record<string, unknown>): Grant {
  return {
    name: String(document.name ?? ''),
    read: document.read === true,
    write: document.write === true,
    administrate: document.administrate === true,
    grantType: String(document.grantType ?? GrantTypes.collection),
  }
}

export function toRole(document: Record<string, unknown>): Role {
  return {
    name: String(document.name ?? ''),
    isAdmin: document.isAdmin === true,
    collectionGrants: Array.isArray(document.collectionGrants)
      ? document.collectionGrants.filter(entry => entry && typeof entry === 'object').map(entry => toGrant(entry as Record<string, unknown>))
      : [],
  }
}
