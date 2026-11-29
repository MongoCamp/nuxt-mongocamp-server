import type { ErrorDescription, ValidationIssue } from '../api'
import { ResponseError } from '../api'

export interface MongocampError {
  status?: number
  message: string
  additionalInfo?: string
  /** The fields of a document that is not valid (400 of a schema, a before-hook or the validator of the collection). */
  issues?: ValidationIssue[]
  /** The error code of the server (`x-error-code`, e.g. 4092 for a version conflict). */
  code?: number
  /** The stored document of a version conflict (409, code 4092), as the server sends it (Extended JSON). */
  current?: Record<string, unknown>
  cause: unknown
}

export async function toMongocampError(error: unknown): Promise<MongocampError> {
  if (error instanceof ResponseError) {
    const status = error.response.status
    let message = `Request failed with status ${status}`
    let additionalInfo: string | undefined
    let issues: ValidationIssue[] | undefined
    let code: number | undefined
    let current: Record<string, unknown> | undefined

    try {
      const body = await error.response.clone().json() as Partial<ErrorDescription>
      if (body?.msg)
        message = body.msg
      additionalInfo = body?.additionalInfo
      if (Array.isArray(body?.issues))
        issues = body.issues
      if (typeof body?.code === 'number')
        code = body.code
      if (body?.current && typeof body.current === 'object')
        current = body.current as Record<string, unknown>
    }
    catch {
      // response body wasn't a JSON ErrorDescription, keep the fallback message
    }

    return {
      status,
      message,
      additionalInfo,
      ...(issues ? { issues } : {}),
      ...(code !== undefined ? { code } : {}),
      ...(current ? { current } : {}),
      cause: error,
    }
  }

  if (error instanceof Error)
    return { message: error.message, cause: error }

  return { message: String(error), cause: error }
}
