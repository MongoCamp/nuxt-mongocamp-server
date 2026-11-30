import type { CollationOptions, CreateIndexesOptions, Document, IndexDescription, IndexDirection } from 'mongodb'
import { decodeAny } from '../bson/json'
import { isPlainObject } from '../bson/request'
import { instantString } from '../bson/iso-instant'
import { legacyDocument, legacyValue } from '../bson/response'
import { parseDuration } from '../config/duration'
import { numberValue } from '../bson/numbers'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import type { JsonObject } from '../http/validate'
import { asObject, optionalBoolean, optionalString } from '../http/validate'

/**
 * Indexes (`IndexRoutes.scala`, `IndexInfoService.scala`, `IndexCreateService.scala`, driver `MongoIndex`): the listing of the driver, the
 * details with the keys in the order of the index, and the checked creation, where a request that the database would refuse (or accept
 * wrongly: a direction of 5 creates the index `z_5`) is a bad request with the code 4006.
 */

export const KeyTypes = ['text', '2dsphere', '2d', 'hashed']
const TextKey = '_fts'
const TextOrderKey = '_ftsx'

function invalid(message: string): MongocampError {
  return MongocampError.badRequest(message, ErrorCodes.invalidIndexKey)
}

function documentOf(value: unknown): Document | undefined {
  return isPlainObject(value) ? value : undefined
}

/** The index as the driver lists it (`MongoIndex`): the keys as map, the fields (of the weights for a text index), the whole document. */
export function mongoIndex(index: Document) {
  const isText = 'textIndexVersion' in index
  const keys = documentOf(index.key) ?? {}
  const weights = documentOf(index.weights) ?? {}
  return {
    name: String(index.name),
    fields: Object.keys(isText ? weights : keys),
    unique: typeof index.unique === 'boolean' ? index.unique : String(index.name).toLowerCase() === '_id_',
    version: numberValue(index.v) ?? -1,
    namespace: typeof index.ns === 'string' ? index.ns : '',
    keys: legacyDocument(keys),
    weights: legacyDocument(weights),
    expire: 'expireAfterSeconds' in index,
    expireAfterSeconds: numberValue(index.expireAfterSeconds) ?? -1,
    text: isText,
    fetched: instantString(new Date()),
    map: legacyDocument(index),
  }
}

export interface IndexKey {
  field: string
  direction: string
}

function direction(value: unknown): string {
  const number = numberValue(value)
  if (number !== undefined) {
    return number === 1 ? '1' : number === -1 ? '-1' : String(number)
  }
  return typeof value === 'string' ? value : String(value)
}

/** The keys in the order of the index; the internal keys of a text index are replaced by its fields. */
export function indexKeys(key: Document, weights?: Document): IndexKey[] {
  return Object.entries(key).flatMap(([field, value]): IndexKey[] => {
    if (field === TextKey) {
      return weights ? Object.keys(weights).map(name => ({ field: name, direction: 'text' })) : [{ field: TextKey, direction: 'text' }]
    }
    if (field === TextOrderKey) {
      return []
    }
    return [{ field, direction: direction(value) }]
  })
}

/** The details of an index (`IndexInfo`): everything the database reports, missing options are `null`. */
export function indexInfo(index: Document) {
  const weights = documentOf(index.weights)
  const optionalMap = (name: string) => {
    const value = documentOf(index[name])
    return value ? legacyDocument(value) : null
  }
  return {
    name: String(index.name),
    keys: indexKeys(documentOf(index.key) ?? {}, weights),
    unique: index.unique === true,
    sparse: index.sparse === true,
    hidden: index.hidden === true,
    partialFilterExpression: optionalMap('partialFilterExpression'),
    collation: optionalMap('collation'),
    weights: weights ? legacyDocument(weights) : null,
    defaultLanguage: typeof index.default_language === 'string' ? index.default_language : null,
    expireAfterSeconds: numberValue(index.expireAfterSeconds) ?? null,
    version: numberValue(index.v) ?? 0,
  }
}

/** The usage of an index (`$indexStats`) without the address of the server. */
export function indexUsage(stats: Document) {
  const accesses = documentOf(stats.accesses) ?? {}
  return {
    name: String(stats.name),
    key: legacyDocument(documentOf(stats.key) ?? {}),
    ops: numberValue(accesses.ops) ?? 0,
    since: legacyValue(accesses.since),
  }
}

/** The keys of a create request: `keys` (1 or -1) or `orderedKeys` (in order, also the key types), not both; empty lists count as not sent. */
export function keysDocument(keys: Record<string, number> | undefined, orderedKeys: IndexKey[] | undefined): Record<string, IndexDirection> {
  const legacy = keys && Object.keys(keys).length > 0 ? keys : undefined
  const ordered = orderedKeys && orderedKeys.length > 0 ? orderedKeys : undefined
  if (legacy && ordered) {
    throw invalid('send the keys of the index as `keys` or as `orderedKeys`, not both')
  }
  const document: Record<string, IndexDirection> = {}
  for (const [field, value] of Object.entries(legacy ?? {})) {
    if (field.trim() === '') {
      throw invalid('the name of a field of the index is empty')
    }
    if (value !== 1 && value !== -1) {
      throw invalid(`the direction of the field ${field} is ${value}, it has to be 1 or -1`)
    }
    document[field] = value
  }
  for (const key of ordered ?? []) {
    if (key.field.trim() === '') {
      throw invalid('the name of a field of the index is empty')
    }
    if (key.field in document) {
      throw invalid(`the field ${key.field} is twice in the keys of the index`)
    }
    if (key.direction === '1' || key.direction === '-1') {
      document[key.field] = Number(key.direction)
    }
    else if (KeyTypes.includes(key.direction)) {
      document[key.field] = key.direction as IndexDirection
    }
    else {
      throw invalid(`the direction of the field ${key.field} is \`${key.direction}\`, it has to be 1, -1 or one of ${KeyTypes.join(', ')}`)
    }
  }
  if (Object.keys(document).length === 0) {
    throw invalid('an index needs at least one key')
  }
  return document
}

const collationEnums: Record<string, string[]> = {
  caseFirst: ['upper', 'lower', 'off'],
  alternate: ['non-ignorable', 'shifted'],
  maxVariable: ['punct', 'space'],
}

/** A checked collation (`IndexCreateService.collation`): a locale is needed, every option has its type, unknown options are refused. */
export function collation(map: Record<string, unknown>): CollationOptions {
  if (!('locale' in map)) {
    throw invalid('a collation needs a locale')
  }
  // `locale` is checked above and set in the loop
  const result: CollationOptions = { locale: '' }
  const show = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(legacyValue(value)))
  for (const [key, value] of Object.entries(map)) {
    switch (key) {
      case 'locale':
        if (typeof value !== 'string') {
          throw invalid(`the collation option locale has to be a text, not \`${show(value)}\``)
        }
        result.locale = value
        break
      case 'caseLevel':
      case 'numericOrdering':
      case 'backwards':
      case 'normalization':
        if (typeof value !== 'boolean') {
          throw invalid(`the collation option ${key} has to be true or false, not \`${show(value)}\``)
        }
        result[key] = value
        break
      case 'strength': {
        const strength = numberValue(value)
        if (strength === undefined) {
          throw invalid(`the collation option strength has to be a number, not \`${show(value)}\``)
        }
        if (!Number.isInteger(strength) || strength < 1 || strength > 5) {
          throw invalid('the collation strength has to be 1 to 5')
        }
        result.strength = strength
        break
      }
      case 'caseFirst':
      case 'alternate':
      case 'maxVariable':
        if (typeof value !== 'string' || !collationEnums[key]!.includes(value)) {
          throw invalid(`the collation option ${key} does not allow the value \`${show(value)}\``)
        }
        result[key] = value
        break
      default:
        throw invalid(`the collation option ${key} is not known`)
    }
  }
  return result
}

/** Seconds of a duration like `90s` or `15d` (Scala `Duration`), cut to whole seconds like `IndexOptions.expireAfter`. */
export function expireAfterSeconds(duration: string): number {
  const millis = parseDuration(duration)
  if (millis === undefined) {
    throw MongocampError.badRequest(`the duration ${duration} is not valid, use for example 15d, 12h or 90s`)
  }
  return Math.floor(millis / 1000)
}

export interface IndexOptionsRequest {
  name?: string | undefined
  background?: boolean | undefined
  defaultLanguage?: string | undefined
  textVersion?: number | undefined
  expireAfter?: string | undefined
  unique?: boolean | undefined
  max?: number | undefined
  min?: number | undefined
  sparse?: boolean | undefined
  hidden?: boolean | undefined
  partialFilterExpression?: Record<string, unknown> | undefined
  weights?: Record<string, number> | undefined
  collation?: Record<string, unknown> | undefined
}

function optionalNumber(body: JsonObject, field: string, integer = false): number | undefined {
  const value = body[field]
  if (value === undefined || value === null) {
    return undefined
  }
  const number = typeof value === 'bigint' ? Number(value) : value
  if (typeof number !== 'number' || (integer && !Number.isInteger(number))) {
    throw MongocampError.decodeFailure('body', `field ${field}`)
  }
  return number
}

function optionalObject(body: JsonObject, field: string): Record<string, unknown> | undefined {
  const value = body[field]
  if (value === undefined || value === null) {
    return undefined
  }
  if (!isPlainObject(value)) {
    throw MongocampError.decodeFailure('body', `field ${field}`)
  }
  return value
}

function integerMap(value: Record<string, unknown> | undefined, field: string): Record<string, number> | undefined {
  if (!value) {
    return undefined
  }
  for (const entry of Object.values(value)) {
    if (typeof entry !== 'number' || !Number.isInteger(entry)) {
      throw MongocampError.decodeFailure('body', `field ${field}`)
    }
  }
  return value as Record<string, number>
}

/** The options of a create request (`IndexOptionsRequest`); maps of filters and collations are decoded like documents. */
export function readIndexOptions(value: unknown): IndexOptionsRequest | undefined {
  if (value === undefined || value === null) {
    return undefined
  }
  const body = asObject(value, 'indexOptionsRequest')
  const partial = optionalObject(body, 'partialFilterExpression')
  const collationMap = optionalObject(body, 'collation')
  return {
    name: optionalString(body, 'name'),
    background: optionalBoolean(body, 'background'),
    defaultLanguage: optionalString(body, 'defaultLanguage'),
    textVersion: optionalNumber(body, 'textVersion', true),
    expireAfter: optionalString(body, 'expireAfter'),
    unique: optionalBoolean(body, 'unique'),
    max: optionalNumber(body, 'max'),
    min: optionalNumber(body, 'min'),
    sparse: optionalBoolean(body, 'sparse'),
    hidden: optionalBoolean(body, 'hidden'),
    partialFilterExpression: partial ? decodeAny(partial) as Record<string, unknown> : undefined,
    weights: integerMap(optionalObject(body, 'weights'), 'weights'),
    collation: collationMap ? decodeAny(collationMap) as Record<string, unknown> : undefined,
  }
}

export function readIndexCreateRequest(value: unknown): { keys?: Record<string, number> | undefined, orderedKeys?: IndexKey[] | undefined, options?: IndexOptionsRequest | undefined } {
  const body = asObject(value)
  const keys = integerMap(optionalObject(body, 'keys'), 'keys')
  let orderedKeys: IndexKey[] | undefined
  if (body.orderedKeys !== undefined && body.orderedKeys !== null) {
    if (!Array.isArray(body.orderedKeys)) {
      throw MongocampError.decodeFailure('body', 'field orderedKeys')
    }
    orderedKeys = body.orderedKeys.map((entry, index) => {
      const key = asObject(entry, `orderedKeys[${index}]`)
      if (typeof key.field !== 'string' || typeof key.direction !== 'string') {
        throw MongocampError.decodeFailure('body', `field orderedKeys[${index}]`)
      }
      return { field: key.field, direction: key.direction }
    })
  }
  return { keys, orderedKeys, options: readIndexOptions(body.indexOptionsRequest) }
}

/** The options of the driver for a create request (`IndexCreateService.indexOptions`). */
export function createOptions(request?: IndexOptionsRequest): CreateIndexesOptions & Omit<IndexDescription, 'key'> {
  const options: CreateIndexesOptions & Omit<IndexDescription, 'key'> = {}
  if (!request) {
    return options
  }
  if (request.name !== undefined) {
    options.name = request.name
  }
  if (request.background !== undefined) {
    options.background = request.background
  }
  if (request.defaultLanguage !== undefined) {
    options.default_language = request.defaultLanguage
  }
  if (request.unique !== undefined) {
    options.unique = request.unique
  }
  if (request.textVersion !== undefined) {
    options.textIndexVersion = request.textVersion
  }
  if (request.max !== undefined) {
    options.max = request.max
  }
  if (request.min !== undefined) {
    options.min = request.min
  }
  if (request.expireAfter !== undefined) {
    options.expireAfterSeconds = expireAfterSeconds(request.expireAfter)
  }
  if (request.sparse !== undefined) {
    options.sparse = request.sparse
  }
  if (request.hidden !== undefined) {
    options.hidden = request.hidden
  }
  if (request.partialFilterExpression !== undefined) {
    options.partialFilterExpression = request.partialFilterExpression
  }
  if (request.weights !== undefined) {
    options.weights = request.weights
  }
  if (request.collation !== undefined) {
    options.collation = collation(request.collation)
  }
  return options
}
