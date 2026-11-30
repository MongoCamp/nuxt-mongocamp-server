import type { CreateCollectionOptions, Document } from 'mongodb'
import { decodeAny } from '../bson/json'
import { convertFields } from '../bson/request'
import { legacyDocument } from '../bson/response'
import type { MongocampDatabase } from '../database'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import type { JsonObject } from '../http/validate'
import { asObject, optionalBoolean, optionalString } from '../http/validate'
import { collectionNames, databaseOf, parseCollectionName } from './names'

/** Creating a collection with options, changing its validation and reading the options (`CollectionOptionsService.scala`). */

export interface CollectionCollation {
  locale: string
  strength: number | null
  caseLevel: boolean | null
  numericOrdering: boolean | null
}

/** A missing option is `null` in the answer (`Option` of the Scala server). */
export interface CollectionOptions {
  capped: boolean | null
  sizeInBytes: number | null
  maxDocuments: number | null
  validator: Record<string, unknown> | null
  validationLevel: string | null
  validationAction: string | null
  collation: CollectionCollation | null
}

const ValidationLevels = ['off', 'moderate', 'strict']
const ValidationActions = ['error', 'warn']

function invalid(message: string): MongocampError {
  return MongocampError.badRequest(message, ErrorCodes.invalidCollectionOptions)
}

function optionalInteger(body: JsonObject, field: string): number | null {
  const value = body[field]
  if (value === undefined || value === null) {
    return null
  }
  const number = typeof value === 'bigint' ? Number(value) : value
  if (typeof number !== 'number' || !Number.isInteger(number)) {
    throw MongocampError.decodeFailure('body', `field ${field}`)
  }
  return number
}

/** The body of the creation and of the change (`CollectionOptions` of the API). */
export function readCollectionOptions(body: unknown): CollectionOptions {
  const object = asObject(body)
  const validator = object.validator
  if (validator !== undefined && validator !== null && (typeof validator !== 'object' || Array.isArray(validator))) {
    throw MongocampError.decodeFailure('body', 'field validator')
  }
  let collation: CollectionCollation | null = null
  if (object.collation !== undefined && object.collation !== null) {
    const raw = asObject(object.collation, 'collation')
    const locale = raw.locale
    if (typeof locale !== 'string') {
      throw MongocampError.decodeFailure('body', 'field collation.locale')
    }
    collation = {
      locale,
      strength: optionalInteger(raw, 'strength'),
      caseLevel: optionalBoolean(raw, 'caseLevel') ?? null,
      numericOrdering: optionalBoolean(raw, 'numericOrdering') ?? null,
    }
  }
  return {
    capped: optionalBoolean(object, 'capped') ?? null,
    sizeInBytes: optionalInteger(object, 'sizeInBytes'),
    maxDocuments: optionalInteger(object, 'maxDocuments'),
    validator: validator ? decodeAny(validator) as Record<string, unknown> : null,
    validationLevel: optionalString(object, 'validationLevel') ?? null,
    validationAction: optionalString(object, 'validationAction') ?? null,
    collation,
  }
}

export const emptyOptions: CollectionOptions = {
  capped: null,
  sizeInBytes: null,
  maxDocuments: null,
  validator: null,
  validationLevel: null,
  validationAction: null,
  collation: null,
}

function checkValidation(options: CollectionOptions): void {
  if (options.validationLevel !== null && !ValidationLevels.includes(options.validationLevel)) {
    throw invalid(`validationLevel has to be one of ${[...ValidationLevels].sort().join(', ')}`)
  }
  if (options.validationAction !== null && !ValidationActions.includes(options.validationAction)) {
    throw invalid(`validationAction has to be one of ${[...ValidationActions].sort().join(', ')}`)
  }
}

export function checkForCreate(options: CollectionOptions): void {
  const capped = options.capped ?? false
  if (capped && !(options.sizeInBytes !== null && options.sizeInBytes > 0)) {
    throw invalid('a capped collection needs sizeInBytes greater than 0')
  }
  if (!capped && (options.sizeInBytes !== null || options.maxDocuments !== null)) {
    throw invalid('sizeInBytes and maxDocuments are only for a capped collection (capped true)')
  }
  if (options.maxDocuments !== null && options.maxDocuments <= 0) {
    throw invalid('maxDocuments has to be greater than 0')
  }
  checkValidation(options)
  if (options.collation) {
    if (options.collation.locale.trim() === '') {
      throw invalid('the locale of the collation is empty')
    }
    const strength = options.collation.strength
    if (strength !== null && (strength < 1 || strength > 5)) {
      throw invalid('the strength of the collation has to be between 1 and 5')
    }
  }
}

export function checkForModify(options: CollectionOptions): void {
  if (options.capped !== null || options.sizeInBytes !== null || options.maxDocuments !== null || options.collation !== null) {
    throw invalid('capped, sizeInBytes, maxDocuments and collation cannot be changed after the creation, only validator, validationLevel and validationAction')
  }
  if (options.validator === null && options.validationLevel === null && options.validationAction === null) {
    throw invalid('nothing to change: send validator, validationLevel or validationAction')
  }
  checkValidation(options)
}

function validatorOf(validator: Record<string, unknown>): Document {
  return convertFields(validator)
}

export function toCreateCollectionOptions(options: CollectionOptions): CreateCollectionOptions {
  const result: CreateCollectionOptions = {}
  if (options.capped) {
    result.capped = true
    if (options.sizeInBytes !== null) {
      result.size = options.sizeInBytes
    }
    if (options.maxDocuments !== null) {
      result.max = options.maxDocuments
    }
  }
  if (options.validator !== null) {
    result.validator = validatorOf(options.validator)
  }
  if (options.validationLevel !== null) {
    result.validationLevel = options.validationLevel as NonNullable<CreateCollectionOptions['validationLevel']>
  }
  if (options.validationAction !== null) {
    result.validationAction = options.validationAction as NonNullable<CreateCollectionOptions['validationAction']>
  }
  if (options.collation) {
    result.collation = {
      locale: options.collation.locale,
      ...(options.collation.strength !== null ? { strength: options.collation.strength as 1 | 2 | 3 | 4 | 5 } : {}),
      ...(options.collation.caseLevel !== null ? { caseLevel: options.collation.caseLevel } : {}),
      ...(options.collation.numericOrdering !== null ? { numericOrdering: options.collation.numericOrdering } : {}),
    }
  }
  return result
}

function numberOf(document: Document, key: string): number | null {
  const value = document[key] as unknown
  if (typeof value === 'number') {
    return Math.trunc(value)
  }
  if (value && typeof value === 'object' && 'valueOf' in value) {
    const number = Number((value as { valueOf: () => unknown }).valueOf())
    return Number.isFinite(number) ? Math.trunc(number) : null
  }
  return null
}

/** The options of the entry of a collection in the answer of `listCollections`. */
export function parseOptions(entry: Document): CollectionOptions {
  const options: Document = entry.options && typeof entry.options === 'object' ? entry.options as Document : {}
  const capped = options.capped === true
  const collationDocument = options.collation && typeof options.collation === 'object' ? options.collation as Document : undefined
  return {
    capped,
    sizeInBytes: capped ? numberOf(options, 'size') : null,
    maxDocuments: capped ? numberOf(options, 'max') : null,
    validator: options.validator && typeof options.validator === 'object' ? legacyDocument(options.validator as Document) : null,
    validationLevel: typeof options.validationLevel === 'string' ? options.validationLevel : null,
    validationAction: typeof options.validationAction === 'string' ? options.validationAction : null,
    collation: collationDocument && typeof collationDocument.locale === 'string'
      ? {
          locale: collationDocument.locale,
          strength: numberOf(collationDocument, 'strength'),
          caseLevel: typeof collationDocument.caseLevel === 'boolean' ? collationDocument.caseLevel : null,
          numericOrdering: typeof collationDocument.numericOrdering === 'boolean' ? collationDocument.numericOrdering : null,
        }
      : null,
  }
}

function notFound(): MongocampError {
  return MongocampError.notFound('collection not found')
}

/** The options of a collection, 404 for a collection that does not exist. */
export async function readOptions(database: MongocampDatabase, collection: string): Promise<CollectionOptions> {
  const name = parseCollectionName(collection)
  const entries = await databaseOf(database, name).listCollections({ name: name.name }).toArray()
  const entry = entries[0]
  if (!entry) {
    throw notFound()
  }
  return parseOptions(entry)
}

/** Changes the validation of a collection (`collMod`) and answers the options after the change. */
export async function modifyOptions(database: MongocampDatabase, collection: string, options: CollectionOptions): Promise<CollectionOptions> {
  const name = parseCollectionName(collection)
  const db = databaseOf(database, name)
  if (!(await collectionNames(db)).includes(name.name)) {
    throw notFound()
  }
  const command: Document = { collMod: name.name }
  if (options.validator !== null) {
    command.validator = validatorOf(options.validator)
  }
  if (options.validationLevel !== null) {
    command.validationLevel = options.validationLevel
  }
  if (options.validationAction !== null) {
    command.validationAction = options.validationAction
  }
  await db.command(command)
  return readOptions(database, collection)
}
