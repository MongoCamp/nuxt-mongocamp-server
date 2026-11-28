import { Binary, BSONRegExp, BSONSymbol, Code, Decimal128, Double, Int32, Long, MaxKey, MinKey, ObjectId, Timestamp } from 'mongodb'
import { MongocampError } from '../http/errors'
import { instantString, parseIsoInstant } from './iso-instant'
import { TextMarker } from './json'
import { javaDoubleString, rawNumber } from './numbers'
import { isPlainObject } from './request'

/**
 * How documents are written in responses.
 *
 * Without the query parameter `extendedJson` the documents are written as the Scala server did (`BsonConverter.asMap` + circe):
 * ObjectIds as hex strings, dates as ISO-8601 instants, every number as JSON number (64 bit integers and decimals with all digits),
 * regular expressions as their pattern. With `extendedJson=relaxed|canonical` they are MongoDB Extended JSON (`ExtendedJsonWriter.scala`).
 */

export type ExtendedJsonMode = 'relaxed' | 'canonical'

const modes: ExtendedJsonMode[] = ['relaxed', 'canonical']

/** The mode of the query parameter `extendedJson`; `undefined` without it. Another value is a bad request. */
export function parseExtendedJsonMode(value: string | null | undefined): ExtendedJsonMode | undefined {
  const text = value?.trim()
  if (!text) {
    return undefined
  }
  const mode = modes.find(candidate => candidate === text.toLowerCase())
  if (!mode) {
    throw MongocampError.badRequest(`extendedJson has to be ${modes.join(' or ')}, not \`${text}\``)
  }
  return mode
}

const uuidSubTypes = new Set([Binary.SUBTYPE_UUID, Binary.SUBTYPE_UUID_OLD])

function uuidString(binary: Binary): string {
  const hex = Buffer.from(binary.buffer).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null
}

/** A value of a document in the default format. */
export function legacyValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null
  }
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value
    case 'number':
      return finiteOrNull(value)
    case 'bigint':
      return rawNumber(value.toString())
  }
  if (Array.isArray(value)) {
    return value.map(legacyValue)
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : instantString(value)
  }
  if (value instanceof ObjectId) {
    return value.toHexString()
  }
  // a Timestamp is a Long in js-bson, so it has to be checked first
  if (value instanceof Timestamp) {
    // the seconds of the timestamp as date (the Scala server read them as milliseconds, which gave a date in January 1970)
    return instantString(new Date(value.t * 1000))
  }
  if (value instanceof Long) {
    return rawNumber(value.toString())
  }
  if (value instanceof Int32) {
    return value.valueOf()
  }
  if (value instanceof Double) {
    return finiteOrNull(value.valueOf())
  }
  if (value instanceof Decimal128) {
    const text = value.toString()
    return /^-?\d/.test(text) ? rawNumber(text) : null
  }
  if (value instanceof Binary) {
    // a UUID as its text; other binary data cannot be written as JSON in this format (Extended JSON has $binary)
    return uuidSubTypes.has(value.sub_type) && value.buffer.length === 16 ? uuidString(value) : null
  }
  if (value instanceof BSONRegExp) {
    return value.pattern
  }
  if (value instanceof RegExp) {
    return value.source
  }
  if (isPlainObject(value)) {
    return legacyDocument(value)
  }
  // MinKey, MaxKey, Code, Symbol, undefined and other special types have no JSON form in this format
  return null
}

/** A document in the default format. */
export function legacyDocument(document: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(document).map(([key, value]) => [key, legacyValue(value)]))
}

// dates that Java's relaxed mode writes as ISO string: 1970-01-01 to 9999-12-31
const maxRelaxedDate = 253_402_300_799_999

function textValue(text: string): unknown {
  // a text that looks like a date is marked: a plain ISO string in a request body is read as a date
  return parseIsoInstant(text) ? { [TextMarker]: text } : text
}

function doubleValue(value: number, mode: ExtendedJsonMode): unknown {
  if (mode === 'canonical' || !Number.isFinite(value)) {
    return { $numberDouble: javaDoubleString(value) }
  }
  return value
}

function dateValue(date: Date, mode: ExtendedJsonMode): unknown {
  const millis = date.getTime()
  if (mode === 'relaxed' && millis >= 0 && millis <= maxRelaxedDate) {
    return { $date: instantString(date) }
  }
  return { $date: { $numberLong: String(millis) } }
}

/** A value of a document as MongoDB Extended JSON. */
export function extendedValue(value: unknown, mode: ExtendedJsonMode): unknown {
  if (value === null) {
    return null
  }
  if (value === undefined) {
    return { $undefined: true }
  }
  switch (typeof value) {
    case 'string':
      return textValue(value)
    case 'boolean':
      return value
    case 'number':
      // a plain number from the driver: whole numbers in the 32 bit range were Int32, everything else a double
      if (Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647 && !Object.is(value, -0)) {
        return mode === 'canonical' ? { $numberInt: String(value) } : value
      }
      return doubleValue(value, mode)
    case 'bigint':
      return mode === 'canonical' ? { $numberLong: value.toString() } : rawNumber(value.toString())
  }
  if (Array.isArray(value)) {
    return value.map(entry => extendedValue(entry, mode))
  }
  if (value instanceof Date) {
    return dateValue(value, mode)
  }
  if (value instanceof ObjectId) {
    return { $oid: value.toHexString() }
  }
  if (value instanceof Int32) {
    return mode === 'canonical' ? { $numberInt: String(value.valueOf()) } : value.valueOf()
  }
  // a Timestamp is a Long in js-bson, so it has to be checked first
  if (value instanceof Timestamp) {
    return { $timestamp: { t: value.t, i: value.i } }
  }
  if (value instanceof Long) {
    return mode === 'canonical' ? { $numberLong: value.toString() } : rawNumber(value.toString())
  }
  if (value instanceof Double) {
    return doubleValue(value.valueOf(), mode)
  }
  if (value instanceof Decimal128) {
    return { $numberDecimal: value.toString() }
  }
  if (value instanceof Binary) {
    return {
      $binary: {
        base64: Buffer.from(value.buffer).toString('base64'),
        subType: value.sub_type.toString(16).toUpperCase().padStart(2, '0'),
      },
    }
  }
  if (value instanceof BSONRegExp) {
    return { $regularExpression: { pattern: textValue(value.pattern), options: value.options } }
  }
  if (value instanceof RegExp) {
    return { $regularExpression: { pattern: textValue(value.source), options: value.flags } }
  }
  if (value instanceof MinKey) {
    return { $minKey: 1 }
  }
  if (value instanceof MaxKey) {
    return { $maxKey: 1 }
  }
  if (value instanceof BSONSymbol) {
    return { $symbol: value.valueOf() }
  }
  if (value instanceof Code) {
    return value.scope ? { $code: value.code, $scope: extendedDocument(value.scope as Record<string, unknown>, mode) } : { $code: value.code }
  }
  if (isPlainObject(value)) {
    return extendedDocument(value, mode)
  }
  return null
}

export function extendedDocument(document: Record<string, unknown>, mode: ExtendedJsonMode): Record<string, unknown> {
  return Object.fromEntries(Object.entries(document).map(([key, value]) => [key, extendedValue(value, mode)]))
}

/** A document for a response: the default format, or Extended JSON for the query parameter `extendedJson`. */
export function documentToJson(document: Record<string, unknown>, mode?: ExtendedJsonMode): Record<string, unknown> {
  return mode ? extendedDocument(document, mode) : legacyDocument(document)
}

/** The id of a document as string for the responses (`MongoCampBsonConverter.idToString`). */
export function idToString(id: unknown): string {
  if (id instanceof ObjectId) {
    return id.toHexString()
  }
  if (typeof id === 'string') {
    return id
  }
  if (id instanceof Int32 || id instanceof Long || typeof id === 'bigint') {
    return id.toString()
  }
  if (id instanceof Double) {
    return javaDoubleString(id.valueOf())
  }
  if (typeof id === 'number') {
    return Number.isInteger(id) ? String(id) : javaDoubleString(id)
  }
  if (id instanceof Decimal128) {
    return javaDoubleString(Number(id.toString()))
  }
  return String(id)
}
