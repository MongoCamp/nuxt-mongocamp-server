import type { ErrorDescription, ValidationIssue } from '../api'
import { ResponseError } from '../api'

export interface MongocampError {
  status?: number
  message: string
  additionalInfo?: string
  /** The fields of a document that is not valid (400 of a schema, a before-hook or the validator of the collection). */
  issues?: ValidationIssue[]
  cause: unknown
}

export async function toMongocampError(error: unknown): Promise<MongocampError> {
  if (error instanceof ResponseError) {
    const status = error.response.status
    let message = `Request failed with status ${status}`
    let additionalInfo: string | undefined
    let issues: ValidationIssue[] | undefined

    try {
      const body = await error.response.clone().json() as Partial<ErrorDescription>
      if (body?.msg)
        message = body.msg
      additionalInfo = body?.additionalInfo
      if (Array.isArray(body?.issues))
        issues = body.issues
    }
    catch {
      // response body wasn't a JSON ErrorDescription, keep the fallback message
    }

    return issues ? { status, message, additionalInfo, issues, cause: error } : { status, message, additionalInfo, cause: error }
  }

  if (error instanceof Error)
    return { message: error.message, cause: error }

  return { message: String(error), cause: error }
}
