import { HTTPError } from 'h3'

/** Body of every error response (`exception/ErrorDescription.scala`). */
export interface ErrorDescription {
  code: number
  msg: string
  additionalInfo: string
}

export const ErrorHeaders = {
  code: 'x-error-code',
  message: 'x-error-message',
  additionalInfo: 'x-error-additional-info',
} as const

/** Counterpart of `MongoCampException`: a status code plus the error code, message and additional info for the client. */
export class MongocampError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: number = -1,
    public readonly additionalInfo: string = '',
  ) {
    super(message)
    this.name = 'MongocampError'
  }

  get description(): ErrorDescription {
    return { code: this.code, msg: this.message, additionalInfo: this.additionalInfo }
  }

  static badRequest(message: string, code = -1): MongocampError {
    return new MongocampError(message, 400, code)
  }

  static notFound(message: string, code = -1): MongocampError {
    return new MongocampError(message, 404, code)
  }
}

/** Header values must be single-line Latin-1, error messages may contain anything. */
function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
}

export function errorResponse(status: number, description: ErrorDescription): Response {
  return new Response(JSON.stringify(description), {
    status,
    headers: {
      'content-type': 'application/json',
      [ErrorHeaders.code]: String(description.code),
      [ErrorHeaders.message]: headerSafe(description.msg),
      [ErrorHeaders.additionalInfo]: headerSafe(description.additionalInfo),
    },
  })
}

/** Maps anything thrown in a handler to the error response of the Scala server (`MongoCampExceptionHandler`). */
export function toErrorResponse(error: unknown): Response {
  const cause = error instanceof HTTPError && error.cause instanceof MongocampError ? error.cause : error
  if (cause instanceof MongocampError) {
    return errorResponse(cause.status, cause.description)
  }
  if (cause instanceof HTTPError) {
    return errorResponse(cause.status, { code: -1, msg: cause.message, additionalInfo: '' })
  }
  // database errors get their own mapping in phase 3 (DatabaseErrorDescription)
  const message = cause instanceof Error ? cause.message : 'Unknown Error'
  return errorResponse(500, { code: -1, msg: message, additionalInfo: '' })
}
