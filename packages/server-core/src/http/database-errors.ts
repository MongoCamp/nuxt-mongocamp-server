import {
  MongoBulkWriteError,
  MongoError,
  MongoNetworkError,
  MongoParseError,
  MongoServerError,
  MongoServerSelectionError,
  MongoTopologyClosedError,
} from 'mongodb'
import type { ErrorDescription, ValidationIssue } from './errors'

/**
 * Describes errors of the database driver for the clients of the API (`DatabaseErrorDescription.scala`).
 *
 * The messages of the driver can contain the address of the database server, the names of the database and the collection and the
 * values of the documents. That must not be sent to the clients, so only the cleaned message and the code of the database are returned.
 * The full error is logged by the caller.
 */

export const ConnectionErrorMessage = 'The database could not be reached'

const serverAddress = /\s+on (?:MongoDB )?server\s+\S+?(?=\.\s|\.$|\s|$)/g
const completeResponse = /\.?\s*The full response is[\s\S]*$/
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const indexBuildPrefix = new RegExp(`(Index build failed): ${uuid}: Collection \\S+ \\(\\s*${uuid}\\s*\\) :: caused by :: `, 'gi')
const duplicateKey = /(E11000 duplicate key error) collection: \S+ index: (\S+)(?: dup key: \{[\s\S]*\})?/g
// an id that is left, with the parentheses around it
const remainingIdentifier = new RegExp(`\\s*(?:\\(\\s*${uuid}\\s*\\)|${uuid})`, 'gi')

/** The database error in an error or in its causes (up to 10 levels). */
export function findDatabaseError(error: unknown, depth = 0): MongoError | undefined {
  if (error instanceof MongoError) {
    return error
  }
  if (!(error instanceof Error) || depth >= 10 || error.cause === error) {
    return undefined
  }
  return findDatabaseError(error.cause, depth + 1)
}

const duplicateKeyCodes = new Set([11000, 11001, 12582])
const notFoundCodes = new Set([
  26, // NamespaceNotFound
  27, // IndexNotFound
])
const conflictCodes = new Set([
  ...duplicateKeyCodes,
  48, // NamespaceExists (also the target of a rename)
  68, // NamespaceExists
  85, // IndexOptionsConflict
  86, // IndexKeySpecsConflict
])
const badRequestCodes = new Set([
  2, // BadValue
  9, // FailedToParse
  14, // TypeMismatch
  40, // ConflictingUpdateOperators
  52, // DollarPrefixedFieldName
  66, // ImmutableField: an update or replace that changes the _id
  67, // CannotCreateIndex
  72, // InvalidOptions
  73, // InvalidNamespace
  121, // DocumentValidationFailure: a document that the validator of the collection refuses
])
// the server reports the checks of a stage or an expression with a code name of the form Location<number>
const locationCodeName = /^Location\d+$/

interface WriteErrorLike {
  code?: unknown
  index?: unknown
  errInfo?: unknown
}

function writeErrorsOf(error: MongoError): WriteErrorLike[] {
  if (error instanceof MongoBulkWriteError) {
    const writeErrors = error.writeErrors as unknown
    if (Array.isArray(writeErrors)) {
      return writeErrors as WriteErrorLike[]
    }
    if (writeErrors && typeof writeErrors === 'object') {
      return Object.values(writeErrors as Record<string, WriteErrorLike>)
    }
  }
  return []
}

/** A code as number; with `promoteValues: false` the driver decodes the error reply of the server with Int32 wrappers too. */
function asCode(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return value
  }
  if (value && typeof value === 'object' && 'valueOf' in value) {
    const number = Number((value as { valueOf: () => unknown }).valueOf())
    return Number.isFinite(number) ? number : undefined
  }
  return undefined
}

function numericCode(error: MongoError): number | undefined {
  return asCode(error.code)
}

/**
 * Status code for a database error: a duplicate key or a conflicting index is a conflict with the data of the client, a missing index or
 * collection is not found, a request that the database cannot parse or execute because of its content is a bad request, everything else
 * stays an internal error (a shutdown, a lost primary, a resource limit, missing rights of the server user).
 */
export function statusOfDatabaseError(error: MongoError): number {
  const writeErrors = writeErrorsOf(error)
  const bulkDuplicate = writeErrors.some((writeError) => {
    const code = asCode(writeError.code)
    return code !== undefined && duplicateKeyCodes.has(code)
  })
  // the code of a bulk write is the one of its first write error (a document that the validator refuses is 121)
  const code = asCode(writeErrors[0]?.code) ?? numericCode(error)
  const codeName = error instanceof MongoServerError ? error.codeName : undefined
  if (bulkDuplicate || (code !== undefined && conflictCodes.has(code))) {
    return 409
  }
  if (code !== undefined && notFoundCodes.has(code)) {
    return 404
  }
  if ((code !== undefined && badRequestCodes.has(code)) || (codeName !== undefined && locationCodeName.test(codeName))) {
    return 400
  }
  return 500
}

function isConnectionError(error: MongoError): boolean {
  return error instanceof MongoNetworkError
    || error instanceof MongoServerSelectionError
    || error instanceof MongoTopologyClosedError
    || error instanceof MongoParseError
}

export function describeDatabaseError(error: MongoError): ErrorDescription {
  if (isConnectionError(error)) {
    return { code: -1, msg: ConnectionErrorMessage, additionalInfo: '' }
  }
  const code = numericCode(error)
  const description: ErrorDescription = {
    code: code !== undefined && code > 0 ? code : -1,
    msg: removeInternalDetails(error.message || 'Error on database request'),
    additionalInfo: '',
  }
  const issues = validationIssuesOf(error)
  if (issues !== undefined) {
    description.issues = issues
  }
  return description
}

const DocumentValidationFailure = 121
const MaxIssues = 100

/**
 * The fields of a document that the validator of the collection refuses (code 121), from the `errInfo.details` of the server (MongoDB 5+):
 * the names of the fields and the rules they break, never the values that were considered. For a bulk write the path starts with the
 * position of the document (`[3].qty`). Undefined for other errors; a validator without details gives one issue for the whole document.
 */
export function validationIssuesOf(error: MongoError): ValidationIssue[] | undefined {
  const writeErrors = writeErrorsOf(error)
  const failed = writeErrors.length > 0
    ? writeErrors.filter(writeError => asCode(writeError.code) === DocumentValidationFailure).map(writeError => ({ prefix: `[${String(asCode(writeError.index) ?? 0)}]`, errInfo: writeError.errInfo }))
    : asCode(error.code) === DocumentValidationFailure ? [{ prefix: '', errInfo: (error as { errInfo?: unknown }).errInfo }] : []
  if (failed.length === 0) {
    return undefined
  }
  const issues: ValidationIssue[] = []
  for (const { prefix, errInfo } of failed) {
    const found: ValidationIssue[] = []
    const details = (errInfo as { details?: unknown } | undefined)?.details
    if (details !== undefined) {
      collectIssues(details, [], found)
    }
    issues.push(...(found.length > 0 ? found : [{ path: '', message: 'the document does not match the validator of the collection' }])
      .map(issue => ({ path: joinPath(prefix, issue.path), message: issue.message })))
  }
  return issues.slice(0, MaxIssues)
}

function joinPath(prefix: string, path: string): string {
  return prefix === '' ? path : path === '' ? prefix : `${prefix}.${path}`
}

function asObjectList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object') : []
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** The expected value of a rule without the considered one: `{ bsonType: 'int' }` → `bsonType int`. */
function specifiedText(specifiedAs: unknown): string | undefined {
  if (specifiedAs === null || typeof specifiedAs !== 'object') {
    return undefined
  }
  const entries = Object.entries(specifiedAs as Record<string, unknown>)
  if (entries.length !== 1) {
    return undefined
  }
  const [name, value] = entries[0]!
  const text = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : Array.isArray(value) && value.every(item => typeof item === 'string') ? value.join('|') : undefined
  return text === undefined ? undefined : `${name} ${text}`
}

/** Walks the `details` of a 121 error (`schemaRulesNotSatisfied`, `propertiesNotSatisfied`, `items`, `clausesNotSatisfied`, ...). */
function collectIssues(node: unknown, path: string[], issues: ValidationIssue[]): void {
  if (issues.length >= MaxIssues || node === null || typeof node !== 'object') {
    return
  }
  const entry = node as Record<string, unknown>
  const at = (...more: string[]) => [...path, ...more].join('.')
  let handled = false
  for (const property of asObjectList(entry.propertiesNotSatisfied)) {
    handled = true
    const name = textOf(property.propertyName) ?? ''
    const description = textOf(property.description)
    if (description !== undefined) {
      issues.push({ path: at(name), message: description })
      continue
    }
    for (const detail of asObjectList(property.details)) {
      collectIssues(detail, [...path, name], issues)
    }
  }
  if (Array.isArray(entry.missingProperties)) {
    handled = true
    for (const name of entry.missingProperties) {
      issues.push({ path: at(String(name)), message: 'is required' })
    }
  }
  if (entry.operatorName === 'additionalProperties' && Array.isArray(entry.additionalProperties)) {
    handled = true
    for (const name of entry.additionalProperties) {
      issues.push({ path: at(String(name)), message: 'is not allowed' })
    }
  }
  const children = [...asObjectList(entry.schemaRulesNotSatisfied), ...asObjectList(entry.clausesNotSatisfied)]
  if (children.length > 0) {
    handled = true
    for (const child of children) {
      collectIssues(child, path, issues)
    }
  }
  if (Array.isArray(entry.details) && !handled) {
    handled = true
    const itemPath = entry.itemIndex !== undefined ? [...path, String(asCode(entry.itemIndex) ?? entry.itemIndex)] : path
    for (const detail of asObjectList(entry.details)) {
      collectIssues(detail, itemPath, issues)
    }
  }
  if (!handled) {
    // a query validator (`{ qty: { $gt: 0 } }`) names its field only in specifiedAs
    const specified = entry.specifiedAs !== null && typeof entry.specifiedAs === 'object' ? Object.keys(entry.specifiedAs as object) : []
    if (path.length === 0 && specified.length === 1 && !specified[0]!.startsWith('$')) {
      path = [specified[0]!]
    }
    const operator = textOf(entry.operatorName)
    const reason = textOf(entry.description) ?? textOf(entry.reason) ?? 'does not match'
    const expected = specifiedText(entry.specifiedAs)
    issues.push({ path: at(), message: [operator !== undefined ? `${operator}: ${reason}` : reason, expected !== undefined ? `(expected ${expected})` : undefined].filter(Boolean).join(' ') })
  }
}

export function removeInternalDetails(message: string): string {
  return removeInternalNames(removeErrorDetails(message.replace(serverAddress, '').replace(completeResponse, '')))
}

/** Removes the `details={...}` of a write error: for a document that the validator refuses they hold the values that were considered. */
export function removeErrorDetails(message: string): string {
  const marker = 'details={'
  const start = message.indexOf(marker)
  if (start < 0) {
    return message
  }
  let depth = 0
  let end = start + marker.length - 1
  let found = false
  while (!found && end < message.length) {
    const char = message.charAt(end)
    if (char === '{') {
      depth += 1
    }
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        found = true
      }
    }
    end += 1
  }
  // the text before the details loses its separator: "..., details={...}" becomes "..."
  let before = message.substring(0, start)
  if (before.endsWith(' ')) {
    before = before.slice(0, -1)
  }
  if (before.endsWith(',')) {
    before = before.slice(0, -1)
  }
  return removeErrorDetails(before + (found ? message.substring(end) : ''))
}

/** Removes the names of the database and the collection, the ids of index builds and the values of a duplicate key from a message. */
export function removeInternalNames(message: string): string {
  return message
    .replace(indexBuildPrefix, (_match, prefix: string) => `${prefix}: `)
    .replace(duplicateKey, (_match, prefix: string, index: string) => `${prefix}, index: ${index}`)
    .replace(remainingIdentifier, '')
}
