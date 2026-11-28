import { createHash } from 'node:crypto'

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

export interface UserInformation {
  userId: string
  /** SHA-256 hex of the password. */
  password: string
  apiKey: string | null
  roles: string[]
}

export interface UserProfile {
  user: string
  isAdmin: boolean
  apiKey: string | null
  roles: string[]
  grants: Grant[]
}

export interface CollectionPermission {
  name: string
  read: boolean
  write: boolean
  administrate: boolean
}

/** Password hash of the Scala server (`AuthHolder.encryptPassword`): SHA-256, lower case hex, no salt. */
export function encryptPassword(password: string): string {
  return createHash('sha256').update(password, 'utf8').digest('hex')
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

/**
 * A logged in user with the roles that were valid for the request (`UserInformation` with `getRoles`): the rights for collections
 * and buckets. Roles are read once per request.
 */
export class AuthorizedUser {
  readonly grants: Grant[]
  readonly isAdmin: boolean

  constructor(readonly user: UserInformation, readonly roles: Role[]) {
    this.grants = mergeGrants(roles)
    this.isAdmin = roles.some(role => role.isAdmin)
  }

  get userId(): string {
    return this.user.userId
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
    return this.isAdmin || this.collectionGrants.some((grant) => {
      const isCollectionGrant = equalsIgnoreCase(grant.name, collection) || equalsIgnoreCase(grant.name, AllNames)
      // a bucket meta grant for all buckets ("*.files") covers every bucket meta collection
      const isBucketMetaGrant = equalsIgnoreCase(grant.name, `${AllNames}${BucketCollectionSuffix}`) && collection.endsWith(BucketCollectionSuffix)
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
    return this.isAdmin || this.bucketGrants.some(grant => (equalsIgnoreCase(grant.name, bucket) || equalsIgnoreCase(grant.name, AllNames)) && grant[right])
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

export function toUserProfile(user: UserInformation, roles: Role[]): UserProfile {
  return {
    user: user.userId,
    isAdmin: roles.some(role => role.isAdmin),
    apiKey: user.apiKey ?? null,
    roles: user.roles,
    grants: mergeGrants(roles),
  }
}

/** A user or role document of the database (or the static configuration) with defaults for missing fields. */
export function toUserInformation(document: Record<string, unknown>): UserInformation {
  return {
    userId: String(document.userId ?? ''),
    password: String(document.password ?? ''),
    apiKey: typeof document.apiKey === 'string' ? document.apiKey : null,
    roles: Array.isArray(document.roles) ? document.roles.map(String) : [],
  }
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
