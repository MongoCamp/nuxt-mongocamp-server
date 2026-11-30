import { MongocampError } from './errors'

/**
 * Checks the shape of a typed request body (a case class in the Scala server). A body that does not fit is a decode failure of the body
 * (400, code 4001), like a circe decoding error in Tapir.
 */

export type JsonObject = Record<string, unknown>

function fail(field: string): never {
  throw MongocampError.decodeFailure('body', `field ${field}`)
}

export function asObject(value: unknown, field = 'body'): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(field)
  }
  return value as JsonObject
}

export function requiredString(body: JsonObject, field: string): string {
  const value = body[field]
  if (typeof value !== 'string') {
    fail(field)
  }
  return value
}

export function optionalString(body: JsonObject, field: string): string | undefined {
  const value = body[field]
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value !== 'string') {
    fail(field)
  }
  return value
}

export function requiredBoolean(body: JsonObject, field: string): boolean {
  const value = body[field]
  if (typeof value !== 'boolean') {
    fail(field)
  }
  return value
}

export function optionalBoolean(body: JsonObject, field: string): boolean | undefined {
  const value = body[field]
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value !== 'boolean') {
    fail(field)
  }
  return value
}

export function optionalInteger(body: JsonObject, field: string): number | undefined {
  const value = body[field]
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    fail(field)
  }
  return value
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(entry => typeof entry === 'string')
}

export function stringList(value: unknown, field: string): string[] {
  if (!isStringList(value)) {
    fail(field)
  }
  return value
}

/** A list field that may be missing (an empty list then). */
export function optionalList<T>(body: JsonObject, field: string, map: (entry: unknown, index: number) => T): T[] {
  const value = body[field]
  if (value === undefined || value === null) {
    return []
  }
  if (!Array.isArray(value)) {
    fail(field)
  }
  return value.map(map)
}
