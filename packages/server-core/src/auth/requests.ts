import type { JsonObject } from '../http/validate'
import { MongocampError } from '../http/errors'
import { asObject, optionalBoolean, optionalList, optionalString, requiredBoolean, requiredString, stringList } from '../http/validate'
import type { Grant, Role, UserInformation } from './model'

/** The bodies of the auth and admin routes (`Login`, `UserInformation`, `Role`, `UpdateRoleRequest`, `PasswordUpdateRequest`). */

export function readLogin(body: unknown): { userId: string, password: string } {
  const object = asObject(body)
  return { userId: requiredString(object, 'userId'), password: requiredString(object, 'password') }
}

export function readPasswordUpdate(body: unknown): string {
  return requiredString(asObject(body), 'password')
}

/** A new user; the password is in plain text. */
export function readUserInformation(body: unknown): UserInformation {
  const object = asObject(body)
  return {
    userId: requiredString(object, 'userId'),
    password: requiredString(object, 'password'),
    // 2.9.0: an empty key means no key (admin UIs send `""` for none); `""` would be one key shared by all such users
    apiKey: optionalString(object, 'apiKey') || null,
    roles: object.roles === undefined || object.roles === null ? [] : stringList(object.roles, 'roles'),
    ...readProfileFields(object),
  }
}

/** 3.0.0: an e-mail address, trimmed and in lower case (unique among the users, case-insensitive). */
export function normalizeEmail(value: string): string {
  const email = value.trim().toLowerCase()
  if (email.length > 254 || !/^[^\s@]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(email)) {
    throw MongocampError.badRequest(`not an e-mail address: ${value}`)
  }
  return email
}

/** The optional profile fields of a new user or of a change (3.0.0). */
function readProfileFields(object: JsonObject): Pick<UserInformation, 'email' | 'emailVerified' | 'displayName' | 'disabled'> {
  const email = optionalString(object, 'email')
  const emailVerified = optionalBoolean(object, 'emailVerified')
  const displayName = optionalString(object, 'displayName')
  const disabled = optionalBoolean(object, 'disabled')
  return {
    ...(email !== undefined && email !== '' ? { email: normalizeEmail(email) } : {}),
    ...(emailVerified !== undefined ? { emailVerified } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(disabled !== undefined ? { disabled } : {}),
  }
}

/** A change of the profile fields of a user (3.0.0, `PATCH /admin/users/{userId}`); `null` (or `""`) removes `email` / `displayName`. */
export interface UserUpdate {
  set: Pick<UserInformation, 'email' | 'emailVerified' | 'displayName' | 'disabled'>
  unset: Array<'email' | 'displayName'>
}

export function readUserUpdate(body: unknown): UserUpdate {
  const object = asObject(body)
  const unset = (['email', 'displayName'] as const).filter(field => object[field] === null || object[field] === '')
  const known = ['email', 'emailVerified', 'displayName', 'disabled']
  const unknown = Object.keys(object).filter(key => !known.includes(key))
  if (unknown.length > 0) {
    throw MongocampError.badRequest(`only ${known.join(', ')} can be changed here: ${unknown.join(', ')}`)
  }
  const set = readProfileFields(Object.fromEntries(Object.entries(object).filter(([key, value]) => value !== null && !(unset as string[]).includes(key))) as JsonObject)
  return { set, unset }
}

/** 3.1.0 (`PATCH /auth/profile`): the fields a user changes in its own profile; `null` (or `""`) removes `displayName`. */
export function readProfileUpdate(body: unknown): UserUpdate {
  const object = asObject(body)
  const unknown = Object.keys(object).filter(key => key !== 'displayName')
  if (unknown.length > 0) {
    throw MongocampError.badRequest(`only displayName can be changed here: ${unknown.join(', ')}`)
  }
  return readUserUpdate(object)
}

export function readGrant(value: unknown, index: number): Grant {
  const object: JsonObject = asObject(value, `collectionGrants[${index}]`)
  return {
    name: requiredString(object, 'name'),
    read: requiredBoolean(object, 'read'),
    write: requiredBoolean(object, 'write'),
    administrate: requiredBoolean(object, 'administrate'),
    grantType: requiredString(object, 'grantType'),
  }
}

export function readRole(body: unknown): Role {
  const object = asObject(body)
  return {
    name: requiredString(object, 'name'),
    isAdmin: requiredBoolean(object, 'isAdmin'),
    collectionGrants: optionalList(object, 'collectionGrants', readGrant),
  }
}

export function readUpdateRole(body: unknown): Pick<Role, 'isAdmin' | 'collectionGrants'> {
  const object = asObject(body)
  return {
    isAdmin: requiredBoolean(object, 'isAdmin'),
    collectionGrants: optionalList(object, 'collectionGrants', readGrant),
  }
}

export function readRoleNames(body: unknown): string[] {
  return stringList(body, 'body')
}
