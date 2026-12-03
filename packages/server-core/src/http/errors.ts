import { HTTPError } from 'h3'
import { describeDatabaseError, findDatabaseError, statusOfDatabaseError } from './database-errors'
import { ErrorCodes } from './error-codes'

/** One field of a document that is not valid: `path` in dot notation (`items.0.qty`, empty for the whole document), `[3].qty` for the fourth document of a request with several. */
export interface ValidationIssue {
  path: string
  message: string
}

/** Body of every error response (`exception/ErrorDescription.scala`); `issues` only for documents that are not valid (2.3.0). */
export interface ErrorDescription {
  code: number
  msg: string
  additionalInfo: string
  issues?: ValidationIssue[]
  /** The stored document of a version conflict (409, code 4092), as Extended JSON. */
  current?: Record<string, unknown>
}

export const ErrorHeaders = {
  code: 'x-error-code',
  message: 'x-error-message',
  additionalInfo: 'x-error-additional-info',
} as const

/** Counterpart of `MongoCampException`: a status code plus the error code, message and additional info for the client. */
export class MongocampError extends Error {
  /**
   * 2.6.0: the stored document of a version conflict with the values of the driver (without secrets), so the answer can use the Extended
   * JSON mode of the request (`currentIn`); `current` is relaxed.
   */
  storedDocument?: Record<string, unknown>
  /** More headers of the answer (2.11.0: `Retry-After` of a 429). */
  headers?: Record<string, string>

  constructor(
    message: string,
    public readonly status: number,
    public readonly code: number = -1,
    public readonly additionalInfo: string = '',
    public readonly issues?: ValidationIssue[],
    public readonly current?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'MongocampError'
  }

  get description(): ErrorDescription {
    const description: ErrorDescription = { code: this.code, msg: this.message, additionalInfo: this.additionalInfo }
    if (this.issues !== undefined) {
      description.issues = this.issues
    }
    if (this.current !== undefined) {
      description.current = this.current
    }
    return description
  }

  static badRequest(message: string, code = -1): MongocampError {
    return new MongocampError(message, 400, code)
  }

  /** 400 for documents that are not valid, with the fields in `issues` (a schema, a before-hook). */
  static validation(issues: ValidationIssue[], message = 'the document is not valid', code: number = ErrorCodes.validationFailed): MongocampError {
    return new MongocampError(message, 400, code, '', issues)
  }

  /** 409 for a write based on an outdated version, with the stored document (as Extended JSON) for the client to show or merge. */
  static versionConflict(current: Record<string, unknown>, storedDocument?: Record<string, unknown>): MongocampError {
    const error = new MongocampError('the document was changed in the meantime: read it again (current) and repeat the change', 409, ErrorCodes.versionConflict, '', undefined, current)
    if (storedDocument !== undefined) {
      error.storedDocument = storedDocument
    }
    return error
  }

  /** 403 and not 401: a client such as the UI clears its session on 401, but the session is fine, only this request is refused. */
  static forbidden(message: string, code = -1): MongocampError {
    return new MongocampError(message, 403, code)
  }

  static unauthorized(message = 'user not authorized', code: number = ErrorCodes.unauthorizedUser): MongocampError {
    return new MongocampError(message, 401, code)
  }

  static notFound(message: string, code = -1): MongocampError {
    return new MongocampError(message, 404, code)
  }

  /** A request that cannot be decoded (`MongoCampDefaultDecodeFailureHandler`): `what` names the input, e.g. `body` or `query parameter page`. */
  static decodeFailure(what: string, additionalInfo = ''): MongocampError {
    return new MongocampError(`Invalid value for: ${what}`, 400, ErrorCodes.decodeFailure, additionalInfo)
  }
}

/** Header values must be single-line Latin-1, error messages may contain anything. */
function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
}

export function errorResponse(status: number, description: ErrorDescription, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(description), {
    status,
    headers: {
      ...extraHeaders,
      'content-type': 'application/json',
      [ErrorHeaders.code]: String(description.code),
      [ErrorHeaders.message]: headerSafe(description.msg),
      [ErrorHeaders.additionalInfo]: headerSafe(description.additionalInfo),
    },
  })
}

export type ErrorLogger = (error: unknown, status: number) => void

const defaultLogger: ErrorLogger = (error, status) => {
  if (status >= 500) {
    console.error('[mongocamp]', error)
  }
}

export interface ErrorResponseOptions {
  /** The message of an unexpected error in the answer (`ERRORS_EXPOSE_INTERNAL`, for development); by default only the log has it. */
  exposeInternal?: boolean | undefined
  /**
   * 2.6.0: the `current` document of a version conflict in the Extended JSON mode of the request (query parameter `extendedJson`);
   * relaxed without.
   */
  currentIn?: ((document: Record<string, unknown>) => Record<string, unknown>) | undefined
}

/** The message of an unexpected error (2.5.0): its text stays in the log, the client gets the request id (header `x-request-id`). */
export const InternalErrorMessage = 'internal server error, the log of the server has the details (x-request-id)'

/**
 * Maps anything thrown in a handler to the error response of the Scala server (`MongoCampExceptionHandler`): a `MongocampError` as it is,
 * a database error with the status for its code and a message without internal names, everything else as 500 with code -1 and a generic
 * message (2.5.0; before, the message of the error, which can name internals).
 */
export function toErrorResponse(error: unknown, log: ErrorLogger = defaultLogger, options: ErrorResponseOptions = {}): Response {
  // h3 wraps errors thrown in a handler in an HTTPError (the original is the cause); its own errors (404 of the router) have a plain object as cause
  const cause = error instanceof HTTPError && error.cause instanceof Error ? error.cause : error
  if (cause instanceof MongocampError) {
    const description = cause.description
    if (cause.storedDocument !== undefined && options.currentIn !== undefined) {
      description.current = options.currentIn(cause.storedDocument)
    }
    return errorResponse(cause.status, description, cause.headers)
  }
  const databaseError = findDatabaseError(cause)
  if (databaseError) {
    const status = statusOfDatabaseError(databaseError)
    log(databaseError, status)
    return errorResponse(status, describeDatabaseError(databaseError))
  }
  if (cause instanceof HTTPError) {
    return errorResponse(cause.status, { code: -1, msg: cause.message, additionalInfo: '' })
  }
  log(cause, 500)
  const message = !options.exposeInternal ? InternalErrorMessage : cause instanceof Error ? cause.message : 'Unknown Error'
  return errorResponse(500, { code: -1, msg: message, additionalInfo: '' })
}
