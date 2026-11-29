import { EJSON, Long, ObjectId } from 'bson'

/**
 * The documents of the server come as relaxed MongoDB Extended JSON since 2.0.0: `{"$oid": ...}` for ObjectIds, `{"$date": ...}` for
 * dates, `{"$numberDecimal": ...}`, `{"$numberLong": ...}` for integers beyond 2^53, and `{"$string": ...}` for a text that looks like a
 * date (the server reads a plain ISO instant in a request as a date, the marker keeps it a text).
 */

const TextMarker = '$string'

// a full ISO-8601 instant with a zone: what the server reads as a date in a request body
const isoInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}

function unwrapTexts(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(unwrapTexts)
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
    if (keys.length === 1 && keys[0] === TextMarker && typeof value[TextMarker] === 'string') {
      return value[TextMarker]
    }
    return Object.fromEntries(keys.map(key => [key, unwrapTexts(value[key])]))
  }
  return value
}

const maxSafe = BigInt(Number.MAX_SAFE_INTEGER)

/** An integer that a JSON number cannot hold exactly as wrapper (relaxed EJSON.serialize would round it). */
function exactInteger(value: bigint): unknown {
  return value > maxSafe || value < -maxSafe ? { $numberLong: value.toString() } : Number(value)
}

function markTexts(value: unknown): unknown {
  if (typeof value === 'string') {
    return isoInstant.test(value) ? { [TextMarker]: value } : value
  }
  if (typeof value === 'bigint') {
    return exactInteger(value)
  }
  if (value instanceof Long) {
    return exactInteger(value.toBigInt())
  }
  if (Array.isArray(value)) {
    return value.map(markTexts)
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, markTexts(entry)]))
  }
  return value
}

/**
 * A document of the server with typed values: `ObjectId`, `Date`, `Decimal128`, `Binary`, `BSONRegExp`, ...; numbers stay numbers, an
 * integer beyond 2^53 is a `bigint`.
 */
export function fromExtendedJson<T = Record<string, unknown>>(document: unknown): T {
  return EJSON.deserialize(unwrapTexts(document) as Record<string, unknown>, { relaxed: true, useBigInt64: true }) as T
}

/**
 * A document with typed values (as `fromExtendedJson` gives it) for a request body: relaxed Extended JSON, a text that looks like a date
 * keeps the marker so that the server stores a text, an integer beyond 2^53 (`bigint`, `Long`) is `{"$numberLong": ...}`.
 */
export function toExtendedJson(document: unknown): Record<string, unknown> {
  return EJSON.serialize(markTexts(document), { relaxed: true }) as Record<string, unknown>
}

/** The id of a document (or the id itself) as text: the hex string of an ObjectId, the value of any other id. */
export function documentId(documentOrId: unknown): string {
  const id = isPlainObject(documentOrId) && '_id' in documentOrId ? documentOrId._id : documentOrId
  if (id instanceof ObjectId) {
    return id.toHexString()
  }
  if (isPlainObject(id)) {
    const [key, value] = Object.entries(id)[0] ?? []
    if ((key === '$oid' || key === '$numberLong' || key === TextMarker) && typeof value === 'string') {
      return value
    }
  }
  return String(id)
}
