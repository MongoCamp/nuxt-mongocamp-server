import type { Middleware, ValidationIssue } from '../api'
import { ResponseError } from '../api'
import { fromExtendedJson } from './extendedJson'
import { toMongocampError } from './toMongocampError'

/** The error code of a version conflict (409). */
export const VersionConflictCode = 4092

/**
 * The error of a request (3.0.0: one type for every client call). It is a `ResponseError` of the generated client — `catch` code that
 * checks `instanceof ResponseError` or reads `error.response` keeps working — with the fields of the error answer of the server: `status`,
 * `message`, `additionalInfo`, `issues` (the fields of a document that is not valid), `code` (`x-error-code`), and for a version conflict
 * (`isConflict`, 409 / 4092) the stored document as `current` (decoded from Extended JSON).
 */
export class MongocampRequestError extends ResponseError {
  status?: number
  additionalInfo?: string
  issues?: ValidationIssue[]
  code?: number
  current?: Record<string, unknown>
  isConflict: boolean

  constructor(response: Response, fields: { message: string, status?: number | undefined, additionalInfo?: string | undefined, issues?: ValidationIssue[] | undefined, code?: number | undefined, current?: Record<string, unknown> | undefined }, cause?: unknown) {
    super(response, fields.message)
    if (cause !== undefined) {
      this.cause = cause
    }
    if (fields.status !== undefined) {
      this.status = fields.status
    }
    if (fields.additionalInfo !== undefined) {
      this.additionalInfo = fields.additionalInfo
    }
    if (fields.issues !== undefined) {
      this.issues = fields.issues
    }
    if (fields.code !== undefined) {
      this.code = fields.code
    }
    if (fields.current !== undefined) {
      this.current = fields.current
    }
    this.isConflict = fields.status === 409 && fields.code === VersionConflictCode
  }

  /** The error of any failure of a call: an error answer of the server, or (status undefined) a network or client error. */
  static async from(error: unknown): Promise<MongocampRequestError> {
    if (error instanceof MongocampRequestError) {
      return error
    }
    const { current, cause: _cause, ...described } = await toMongocampError(error)
    const response = error instanceof ResponseError ? error.response : Response.error()
    return new MongocampRequestError(response, {
      ...described,
      ...(current !== undefined ? { current: fromExtendedJson<Record<string, unknown>>(current) } : {}),
    }, error)
  }
}

/** Whether an error is a `MongocampRequestError` (narrows in a `catch`). */
export function isMongocampError(error: unknown): error is MongocampRequestError {
  return error instanceof MongocampRequestError
}

/**
 * Turns every error answer of the generated client into a `MongocampRequestError` (3.0.0, used by `createMongocampApis`): the clients of
 * `useMongocampApi()` and the `useMongocampApi*` wrappers throw the same type as the typed composables.
 */
export const mongocampErrorMiddleware: Middleware = {
  post: async ({ response }) => {
    if (response.status < 200 || response.status >= 300) {
      throw await MongocampRequestError.from(new ResponseError(response, 'Response returned an error code'))
    }
    return response
  },
}
