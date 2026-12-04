import { Long } from 'mongodb'
import { MongocampError } from '../http/errors'
import { parseIsoInstant } from './iso-instant'
import { isLongRange, rawNumber } from './numbers'

/** The key of the wrapper `{"$string": "..."}`: a text that looks like a date stays a text (`CirceSchema.TextMarker`). */
export const TextMarker = '$string'

const integerSource = /^-?\d+$/

/**
 * Parses JSON without losing the precision of large integers: a whole number that a JavaScript number cannot hold exactly is a bigint.
 * Everything else is plain JSON.
 */
export function parseJson(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value) && context?.source && integerSource.test(context.source)) {
      return BigInt(context.source)
    }
    return value
  })
}

/** Parses a request body; malformed JSON is a decode failure of the body (400, code 4001). */
export function parseJsonBody(text: string): unknown {
  try {
    return parseJson(text)
  }
  catch (error) {
    throw MongocampError.decodeFailure('body', error instanceof Error ? error.message : '')
  }
}

/** Writes JSON; bigints and `Long`s are written with all their digits. */
export function stringifyJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (typeof entry === 'bigint') {
      return rawNumber(entry.toString())
    }
    if (entry instanceof Long) {
      return rawNumber(entry.toString())
    }
    return entry
  })
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json')
  return new Response(stringifyJson(body), { ...init, headers })
}

/**
 * 3.0.0 (plan 12 phase 20): an answer of documents that `documentToJson` converted already (no `Long` or bigint left, exact numbers are
 * `JSON.rawJSON`): written without the replacer of `stringifyJson`, which is called for every value (about a fifth of a large page read).
 */
export function convertedJsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(body), { ...init, headers })
}

/**
 * The values of a JSON object of type `Map[String, Any]` in a request (documents, filters, updates), as the Scala server decodes them
 * (`CirceSchema.decodeFromJson`):
 * - a whole number is a 64 bit integer (`Long`), other numbers are doubles
 * - a string that is an ISO-8601 instant is a `Date`
 * - `{"$string": "..."}` stays as it is, the text is unwrapped by `convertFields`
 */
export function decodeAny(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value === 'bigint') {
    return isLongRange(value) ? Long.fromBigInt(value) : Number(value)
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) && Math.abs(value) <= 9.2e18 ? Long.fromNumber(value) : value
  }
  if (typeof value === 'string') {
    return parseIsoInstant(value) ?? value
  }
  if (Array.isArray(value)) {
    return value.map(decodeAny)
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 1 && entries[0]![0] === TextMarker && typeof entries[0]![1] === 'string') {
      return { [TextMarker]: entries[0]![1] }
    }
    return Object.fromEntries(entries.map(([key, entry]) => [key, decodeAny(entry)]))
  }
  return value
}

/** `decodeAny` for a value that must be a JSON object (`Map[String, Any]`); anything else is a decode failure of `what`. */
export function decodeAnyObject(value: unknown, what = 'body'): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw MongocampError.decodeFailure(what)
  }
  return decodeAny(value) as Record<string, unknown>
}
