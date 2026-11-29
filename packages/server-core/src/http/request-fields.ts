import type { HttpRequestFields } from '../events/bus'
import type { RequestLog } from '../logger'
import { ErrorHeaders } from './errors'
import { PaginationHeaders } from './paging'

/** The fields of the server in the wide event of a request (key `mongocamp`). */
export interface MongocampRequestFields {
  requestId: string
  /** The operationId of the OpenAPI spec (`listDocuments`), `NOT_SET` for an unknown route. */
  operation: string
  controller: string
  /** The user the request was authenticated as; missing for public routes and invalid credentials. */
  user?: string
  database?: string
  collection?: string
  bucket?: string
  /** All matching rows of a paged list (`x-pagination-count-rows`). */
  rows?: number
  /** `x-error-code` and `x-error-message` of an error response. */
  errorCode?: string
  errorMessage?: string
}

const resourcePattern = /^\/mongodb\/(collections|buckets|databases)\/([^/]+)/

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment)
  }
  catch {
    return segment
  }
}

export function requestFields(request: Request, response: Response, fields: HttpRequestFields, user: string | undefined): MongocampRequestFields {
  const result: MongocampRequestFields = { requestId: fields.requestId, operation: fields.methodName, controller: fields.controller }
  if (user) {
    result.user = user
  }
  const match = resourcePattern.exec(new URL(request.url).pathname)
  if (match && match[2] !== 'info') {
    const name = decoded(match[2]!)
    if (match[1] === 'collections') {
      result.collection = name
    }
    else if (match[1] === 'buckets') {
      result.bucket = name
    }
    else if (match[2] !== 'infos') {
      result.database = name
    }
  }
  const rows = Number.parseInt(response.headers.get(PaginationHeaders.countRows) ?? '', 10)
  if (Number.isFinite(rows)) {
    result.rows = rows
  }
  if (response.status >= 400) {
    const code = response.headers.get(ErrorHeaders.code)
    const message = response.headers.get(ErrorHeaders.message)
    if (code) {
      result.errorCode = code
    }
    if (message) {
      result.errorMessage = message
    }
  }
  return result
}

/** Adds the fields to the wide event; a log that refuses them (already emitted) never breaks the answer. */
export function addRequestFields(log: RequestLog, request: Request, response: Response, fields: HttpRequestFields, user: string | undefined): void {
  try {
    log.set({ mongocamp: requestFields(request, response, fields, user) })
  }
  catch {
    // the host decides about its log, the answer of the request is already made
  }
}
