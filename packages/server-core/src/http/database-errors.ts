import {
  MongoBulkWriteError,
  MongoError,
  MongoNetworkError,
  MongoParseError,
  MongoServerError,
  MongoServerSelectionError,
  MongoTopologyClosedError,
} from 'mongodb'
import type { ErrorDescription } from './errors'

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
  67, // CannotCreateIndex
  72, // InvalidOptions
  73, // InvalidNamespace
  121, // DocumentValidationFailure: a document that the validator of the collection refuses
])
// the server reports the checks of a stage or an expression with a code name of the form Location<number>
const locationCodeName = /^Location\d+$/

interface WriteErrorLike {
  code?: unknown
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
  return {
    code: code !== undefined && code > 0 ? code : -1,
    msg: removeInternalDetails(error.message || 'Error on database request'),
    additionalInfo: '',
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
