import type { JsonObject } from '../http/validate'
import { asObject, optionalList, optionalString, requiredBoolean, requiredString, stringList } from '../http/validate'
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
  }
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
