import { Binary, BSONRegExp, Decimal128, Double, Int32, Long, MaxKey, MinKey, ObjectId, Timestamp, UUID } from 'mongodb'
import { MongocampError } from '../http/errors'
import { parseIsoInstant } from './iso-instant'
import { TextMarker } from './json'
import { integerValue, isLongRange, numberValue } from './numbers'

/**
 * Converts the decoded values of a request (`decodeAny`) into the values that are stored or used in a filter, like
 * `MongoCampBsonConverter.convertFields` and `ExtendedJsonConverter.scala`.
 */

export type PlainObject = Record<string, unknown>

export function isPlainObject(value: unknown): value is PlainObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const objectIdPattern = /^[0-9a-f]{24}$/i

export function isObjectIdString(value: unknown): value is string {
  return typeof value === 'string' && objectIdPattern.test(value)
}

function preview(value: unknown): string {
  let text: string
  if (typeof value === 'string') {
    text = value
  }
  else {
    try {
      text = JSON.stringify(value, (_key, entry: unknown) => typeof entry === 'bigint' || entry instanceof Long ? entry.toString() : entry) ?? String(value)
    }
    catch {
      text = String(value)
    }
  }
  return text.slice(0, 60)
}

function invalid(key: string, expected: string, got: unknown): MongocampError {
  return MongocampError.badRequest(`the value of "${key}" must be ${expected}, got ${preview(got)}`)
}

/** The Extended JSON wrappers that give a value its BSON type. `$date`, `$numberLong` and `$string` are converted separately. */
export const WrapperKeys = new Set(['$numberInt', '$numberDouble', '$numberDecimal', '$oid', '$binary', '$timestamp', '$regularExpression', '$uuid', '$minKey', '$maxKey'])

const singleKey = (map: PlainObject): string | undefined => {
  const keys = Object.keys(map)
  return keys.length === 1 ? keys[0] : undefined
}

/** The converted value for a wrapper map, `undefined` for a map that is not one (exactly one wrapper key). */
export function convertWrapper(map: PlainObject): unknown {
  const key = singleKey(map)
  if (key === undefined || !WrapperKeys.has(key)) {
    return undefined
  }
  const value = map[key]
  switch (key) {
    case '$numberInt': return new Int32(numberInt(value))
    case '$numberDouble': return new Double(numberDouble(value))
    case '$numberDecimal': return numberDecimal(value)
    case '$oid': return objectId(value)
    case '$binary': return binary(value)
    case '$timestamp': return timestamp(value)
    case '$regularExpression': return regularExpression(value)
    case '$uuid': return uuid(value)
    case '$minKey': return minMaxKey(key, value, new MinKey())
    case '$maxKey': return minMaxKey(key, value, new MaxKey())
  }
  return undefined
}

const int32Min = -2_147_483_648
const int32Max = 2_147_483_647

function numberInt(value: unknown): number {
  if (typeof value === 'string') {
    const text = value.trim()
    const parsed = /^[+-]?\d+$/.test(text) ? Number(text) : Number.NaN
    if (Number.isInteger(parsed) && parsed >= int32Min && parsed <= int32Max) {
      return parsed
    }
    throw invalid('$numberInt', 'a number with up to 32 bit', value)
  }
  const integer = integerValue(value)
  if (integer !== undefined && typeof value !== 'boolean') {
    if (integer >= int32Min && integer <= int32Max) {
      return Number(integer)
    }
    throw invalid('$numberInt', 'a number with up to 32 bit', value)
  }
  throw invalid('$numberInt', 'a string with a number with up to 32 bit', value)
}

function numberDouble(value: unknown): number {
  if (typeof value === 'string') {
    const text = value.trim()
    if (text === 'NaN') {
      return Number.NaN
    }
    if (text === 'Infinity') {
      return Number.POSITIVE_INFINITY
    }
    if (text === '-Infinity') {
      return Number.NEGATIVE_INFINITY
    }
    const parsed = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : Number.NaN
    if (!Number.isNaN(parsed)) {
      return parsed
    }
    throw invalid('$numberDouble', 'a decimal number, NaN, Infinity or -Infinity', value)
  }
  const number = numberValue(value)
  if (number !== undefined) {
    return number
  }
  throw invalid('$numberDouble', 'a string with a decimal number', value)
}

function numberDecimal(value: unknown): Decimal128 {
  if (typeof value === 'string') {
    try {
      return Decimal128.fromString(value.trim())
    }
    catch {
      throw invalid('$numberDecimal', 'a decimal number with up to 34 digits', value)
    }
  }
  throw invalid('$numberDecimal', 'a string with a decimal number', value)
}

function objectId(value: unknown): ObjectId {
  if (isObjectIdString(value)) {
    return new ObjectId(value)
  }
  throw invalid('$oid', 'a string with 24 hexadecimal characters', value)
}

function fields(key: string, value: unknown, expected: string): PlainObject {
  if (isPlainObject(value)) {
    return value
  }
  throw invalid(key, expected, value)
}

const base64Pattern = /^(?:[a-z\d+/]{4})*(?:[a-z\d+/]{2}==|[a-z\d+/]{3}=)?$/i

function binary(value: unknown): Binary {
  const expected = 'an object with "base64" and "subType"'
  const map = fields('$binary', value, expected)
  const base64 = map.base64
  const subType = map.subType
  if (typeof base64 !== 'string' || typeof subType !== 'string') {
    throw invalid('$binary', expected, value)
  }
  if (!base64Pattern.test(base64)) {
    throw invalid('$binary', 'valid base64 in base64', base64)
  }
  const code = /^\+?[0-9a-f]+$/i.test(subType) ? Number.parseInt(subType, 16) : Number.NaN
  if (!(code >= 0 && code <= 255)) {
    throw invalid('$binary', 'a subType of one byte as hexadecimal text', subType)
  }
  return new Binary(Buffer.from(base64, 'base64'), code)
}

function timestamp(value: unknown): Timestamp {
  const expected = 'an object with the numbers "t" and "i"'
  const map = fields('$timestamp', value, expected)
  const unsigned = (name: string): number => {
    const number = numberValue(map[name])
    const truncated = number === undefined ? undefined : Math.trunc(number)
    if (truncated === undefined || truncated < 0 || truncated > 4_294_967_295) {
      throw invalid('$timestamp', `a number from 0 to 4294967295 in "${name}"`, value)
    }
    return truncated
  }
  if (Object.keys(map).length !== 2) {
    throw invalid('$timestamp', expected, value)
  }
  return new Timestamp({ t: unsigned('t'), i: unsigned('i') })
}

function regularExpression(value: unknown): BSONRegExp {
  const expected = 'an object with "pattern" and "options"'
  const map = fields('$regularExpression', value, expected)
  if (typeof map.pattern !== 'string') {
    throw invalid('$regularExpression', expected, value)
  }
  const options = typeof map.options === 'string' ? map.options : ''
  if (![...options].every(option => 'imsxlu'.includes(option))) {
    throw invalid('$regularExpression', 'options of the letters i m s x l u', options)
  }
  return new BSONRegExp(map.pattern, options)
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function uuid(value: unknown): Binary {
  if (typeof value === 'string') {
    if (uuidPattern.test(value)) {
      return new UUID(value)
    }
    throw invalid('$uuid', 'a UUID like 123e4567-e89b-12d3-a456-426614174000', value)
  }
  throw invalid('$uuid', 'a string with a UUID', value)
}

function minMaxKey<T>(key: string, value: unknown, result: T): T {
  if (value === '1' || numberValue(value) === 1) {
    return result
  }
  throw invalid(key, '1', value)
}

function convertNumberLong(value: unknown): Long {
  if (typeof value === 'string') {
    if (/^[+-]?\d+$/.test(value)) {
      const parsed = BigInt(value)
      if (isLongRange(parsed)) {
        return Long.fromBigInt(parsed)
      }
    }
    throw MongocampError.badRequest(`the value of "$numberLong" must be a number with up to 64 bit, got ${value}`)
  }
  const integer = value instanceof Int32 || value instanceof Long || typeof value === 'number' || typeof value === 'bigint' ? integerValue(value) : undefined
  if (integer !== undefined && isLongRange(integer)) {
    return Long.fromBigInt(integer)
  }
  throw MongocampError.badRequest('the value of "$numberLong" must be a string with a number')
}

function convertDateWrapper(value: unknown): Date {
  if (value instanceof Date) {
    return value
  }
  if (typeof value === 'string') {
    const date = parseIsoInstant(value)
    if (date) {
      return date
    }
    throw MongocampError.badRequest('the value of "$date" must be an ISO-8601 instant with a zone, for example 2024-06-15T12:00:00Z')
  }
  if (isPlainObject(value) && singleKey(value) === '$numberLong') {
    return new Date(Number(convertNumberLong(value.$numberLong).toBigInt()))
  }
  const number = typeof value === 'number' || typeof value === 'bigint' || value instanceof Long || value instanceof Int32 || value instanceof Double ? numberValue(value) : undefined
  if (number !== undefined) {
    return new Date(Math.trunc(number))
  }
  throw MongocampError.badRequest('the value of "$date" must be an ISO-8601 instant or the epoch milliseconds')
}

function convertText(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  throw MongocampError.badRequest('the value of "$string" must be a text')
}

function convertValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(convertValue)
  }
  if (isPlainObject(value)) {
    const key = singleKey(value)
    if (key === '$date') {
      return convertDateWrapper(value.$date)
    }
    if (key === '$numberLong') {
      return convertNumberLong(value.$numberLong)
    }
    if (key === TextMarker) {
      return convertText(value[TextMarker])
    }
    const wrapper = convertWrapper(value)
    return wrapper !== undefined ? wrapper : convertFields(value)
  }
  return value
}

/**
 * Converts the values of a document or filter: the Extended JSON wrappers (`$date`, `$numberLong`, `$string` and the ones of
 * `WrapperKeys`), also nested in objects, lists and the operators of a filter. The `_id` fields are converted by `convertIdValue`.
 */
export function convertFields(map: PlainObject): PlainObject {
  return Object.fromEntries(Object.entries(map).map(([key, value]) => [key, key === '_id' ? convertIdValue(value) : convertValue(value)]))
}

// operators of a filter on _id, the values of these operators are ids
const idOperators = new Set(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', '$all'])
const valueWrapperKeys = new Set([...WrapperKeys, '$date', '$numberLong', TextMarker])

/**
 * Converts the value of an `_id` field. The id of a document can be any value, so only values that are ObjectIds are converted: a string
 * with 24 hex characters or `{"$oid": "..."}`, also in the values of the comparison operators. Other values stay as they are.
 */
export function convertIdValue(id: unknown): unknown {
  if (id instanceof ObjectId) {
    return id
  }
  if (isObjectIdString(id)) {
    return new ObjectId(id)
  }
  if (isPlainObject(id)) {
    const key = singleKey(id)
    if (key === '$oid') {
      return convertIdField(id.$oid)
    }
    // the id can be any value: a wrapper gives it its type (`{"$numberInt": "5"}`, `{"$uuid": "..."}`)
    if (key !== undefined && valueWrapperKeys.has(key)) {
      return convertValue(id)
    }
    return Object.fromEntries(Object.entries(id).map(([operator, value]) => [operator, idOperators.has(operator) ? convertIdValue(value) : value]))
  }
  if (Array.isArray(id)) {
    return id.map(convertIdValue)
  }
  return id
}

const numberPattern = /^-?\d+(?:\.\d+)?$/

/**
 * The filter for the id in the path of a request. Beside the ObjectId (24 hex characters) or the string itself, an id that looks like a
 * number is also searched as number: `12345` finds the document with the id `"12345"` and the one with the id `12345`.
 */
export function pathIdFilter(id: string): PlainObject {
  const converted = convertIdValue(id)
  let candidates: unknown[]
  if (converted instanceof ObjectId) {
    candidates = [converted]
  }
  else if (numberPattern.test(id)) {
    const integer = /^-?\d+$/.test(id) ? BigInt(id) : undefined
    const number = integer !== undefined && isLongRange(integer) ? Long.fromBigInt(integer) : Number(id)
    candidates = [id, number]
  }
  else {
    candidates = [id]
  }
  return candidates.length === 1 ? { _id: candidates[0] } : { _id: { $in: candidates } }
}

/** Only for ids that must be an ObjectId (file ids); the ids of documents can have any type. */
export function convertIdField(id: unknown): ObjectId {
  if (id instanceof ObjectId) {
    return id
  }
  const value = String(id)
  if (isObjectIdString(value)) {
    return new ObjectId(value)
  }
  throw MongocampError.badRequest('the id is not a valid ObjectId, it must be a string with 24 hexadecimal characters')
}

/**
 * An update document from a plain map (`convertToOperationMap`): operators (`$inc`, ...) stay as they are, a field with `null` is
 * `$unset`, every other field is `$set`. Plain fields are merged into an explicit `$set`/`$unset` of the same request.
 */
export function convertToOperationMap(map: PlainObject): PlainObject {
  const result: PlainObject = {}
  const operation = (name: '$set' | '$unset'): PlainObject => {
    const existing = result[name]
    if (isPlainObject(existing)) {
      return existing
    }
    const created: PlainObject = {}
    result[name] = created
    return created
  }
  for (const [key, value] of Object.entries(convertFields(map))) {
    if (key.startsWith('$')) {
      result[key] = isPlainObject(result[key]) && isPlainObject(value) ? { ...(result[key] as PlainObject), ...value } : value
    }
    else if (value === null) {
      operation('$unset')[key] = ''
    }
    else {
      operation('$set')[key] = value
    }
  }
  return result
}
