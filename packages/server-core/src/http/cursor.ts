import type { Document } from 'mongodb'
import { BSON } from 'mongodb'
import { MongocampError } from './errors'

/**
 * Cursor (keyset) paging: instead of skipping `(page - 1) * rows` documents, the next page starts after the sort values of the last
 * document of the previous one. The sort always ends with `_id`, so the order is total and every document comes exactly once.
 *
 * The token is opaque for clients: base64url of the canonical Extended JSON `{ s: [[field, direction], ...], v: [value, ...] }`, so BSON
 * types (ObjectId, dates, Int64, Decimal128) survive the round trip. Limits: a sort field must hold one BSON type in all documents (and
 * null or missing); an array in a sort field does not page correctly (MongoDB sorts it by its smallest or largest element).
 */

export type SortKeys = Array<[string, 1 | -1]>

interface CursorToken {
  s: SortKeys
  v: unknown[]
}

/** The sort of a cursor request: the requested fields in their order, then `_id` ascending when it is not one of them. */
export function cursorSort(sort: Record<string, unknown>): SortKeys {
  const keys: SortKeys = Object.entries(sort).map(([field, direction]) => [field, Number(direction) < 0 ? -1 : 1])
  return keys.some(([field]) => field === '_id') ? keys : [...keys, ['_id', 1]]
}

function valueAt(document: Document, path: string): unknown {
  let current: unknown = document
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') {
      return null
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return current === undefined ? null : current
}

/** The token that continues after `document` (read with the projection of `cursorProjection`). */
export function encodeCursor(sort: SortKeys, document: Document): string {
  const token: CursorToken = { s: sort, v: sort.map(([field]) => valueAt(document, field)) }
  return Buffer.from(BSON.EJSON.stringify(token, { relaxed: false }), 'utf8').toString('base64url')
}

function invalidCursor(): MongocampError {
  return MongocampError.decodeFailure('query parameter after')
}

/** The sort values of a token; a token that cannot be read or belongs to another sort is a decode failure (400, code 4001). */
export function decodeCursor(token: string, sort: SortKeys): unknown[] {
  let decoded: unknown
  try {
    decoded = BSON.EJSON.parse(Buffer.from(token, 'base64url').toString('utf8'), { relaxed: false })
  }
  catch {
    throw invalidCursor()
  }
  const { s, v } = (decoded ?? {}) as Partial<CursorToken>
  if (!Array.isArray(s) || !Array.isArray(v) || v.length !== sort.length || JSON.stringify(s) !== JSON.stringify(sort)) {
    throw invalidCursor()
  }
  return v
}

/**
 * Documents after `value` in the order of one field. MongoDB sorts null and missing before every other value, and `$gt` / `$lt` only
 * compare values of the same type, so null needs its own conditions: after null (ascending) is every value that is not null, after a
 * value (descending) are the smaller values and null.
 */
function afterValue(field: string, direction: 1 | -1, value: unknown): Document | undefined {
  if (value === null) {
    return direction === 1 ? { [field]: { $ne: null } } : undefined
  }
  return direction === 1 ? { [field]: { $gt: value } } : { $or: [{ [field]: { $lt: value } }, { [field]: null }] }
}

/** The filter of the documents after the token values: `a > x OR (a = x AND b > y) OR ...` for the sort `a, b, ...`. */
export function afterFilter(sort: SortKeys, values: unknown[]): Document {
  const branches: Document[] = []
  for (let index = 0; index < sort.length; index++) {
    const [field, direction] = sort[index]!
    const after = afterValue(field, direction, values[index])
    if (after) {
      const equal = sort.slice(0, index).map(([previous], position) => ({ [previous]: values[position] }))
      branches.push(equal.length === 0 ? after : { $and: [...equal, after] })
    }
  }
  return branches.length === 0 ? { _id: { $exists: false } } : branches.length === 1 ? branches[0]! : { $or: branches }
}

function isExclusion(projection: Record<string, unknown>): boolean {
  const values = Object.entries(projection).filter(([field]) => field !== '_id').map(([, value]) => value)
  return values.length > 0 && values.every(value => value === 0 || value === false)
}

function related(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)
}

/**
 * The projection with the sort fields that the token needs, and the fields to remove from the response again because the client's
 * projection did not ask for them.
 */
export function cursorProjection(projection: Record<string, unknown>, sort: SortKeys): { projection: Record<string, unknown>, added: string[] } {
  if (Object.keys(projection).length === 0) {
    return { projection, added: [] }
  }
  const result = { ...projection }
  const added: string[] = []
  const exclusion = isExclusion(projection)
  for (const [field] of sort) {
    const value = projection[field]
    if (field === '_id') {
      if (value === 0 || value === false) {
        delete result._id
        added.push('_id')
      }
      continue
    }
    if (exclusion) {
      for (const excluded of Object.keys(projection).filter(key => related(key, field))) {
        Reflect.deleteProperty(result, excluded)
        added.push(excluded)
      }
    }
    else if (!Object.keys(projection).some(key => key !== '_id' && (key === field || field.startsWith(`${key}.`)))) {
      result[field] = 1
      added.push(field)
    }
  }
  return { projection: result, added }
}

/**
 * Removes the fields that `cursorProjection` added to the client's `projection`. With an inclusion projection, a field whose top-level
 * field the client did not ask for at all goes as a whole; otherwise only the value at the path itself.
 */
export function stripAdded(document: Document, added: string[], projection: Record<string, unknown>): Document {
  if (added.length === 0) {
    return document
  }
  const exclusion = isExclusion(projection)
  const requested = Object.keys(projection).filter(key => key !== '_id' && projection[key] !== 0 && projection[key] !== false)
  for (const path of added) {
    const segments = path.split('.')
    const top = segments[0]!
    if (segments.length === 1 || (!exclusion && !requested.some(key => related(key, top)))) {
      Reflect.deleteProperty(document, top)
      continue
    }
    let parent: unknown = document
    for (const segment of segments.slice(0, -1)) {
      parent = parent && typeof parent === 'object' ? (parent as Record<string, unknown>)[segment] : undefined
    }
    if (parent && typeof parent === 'object') {
      Reflect.deleteProperty(parent, segments.at(-1)!)
    }
  }
  return document
}
