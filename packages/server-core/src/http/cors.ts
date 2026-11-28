import { randomBytes } from 'node:crypto'
import { ConfigKeys } from '../config/definitions'
import type { ConfigStore } from '../config/store'
import type { VersionInfo } from '../context'

/**
 * Headers of every response (`CorsInterceptor`, `HeadersInterceptor` and the preflight route of `Server.scala`): the CORS headers, the
 * `server` header and a request id. Error responses get them too, so a browser can read the error.
 */

const allowedMethods = 'OPTIONS, POST, PUT, PATCH, GET, DELETE'

function requestOrigin(request: Request): string | undefined {
  const origin = request.headers.get('origin')
  if (origin) {
    return origin
  }
  const referer = request.headers.get('referer')
  return referer ? referer.replace(/\/$/, '') : undefined
}

export function corsHeaders(config: ConfigStore, origin: string | undefined): Record<string, string> {
  const allowedOrigins = config.list(ConfigKeys.CorsOriginsAllowed).filter(entry => entry !== '')
  let allowOrigin: string
  if (origin !== undefined && allowedOrigins.includes(origin)) {
    allowOrigin = origin
  }
  else if (allowedOrigins.length === 0) {
    allowOrigin = '*'
  }
  else {
    allowOrigin = allowedOrigins[0]!
  }
  return {
    'access-control-allow-origin': allowOrigin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': config.list(ConfigKeys.CorsHeadersAllowed).join(','),
    'access-control-expose-headers': config.list(ConfigKeys.CorsHeadersExposed).join(','),
  }
}

/** The answer to a CORS preflight request (`OPTIONS` on any path). */
export function preflightResponse(request: Request, config: ConfigStore): Response {
  return new Response(null, {
    status: 200,
    headers: {
      ...corsHeaders(config, requestOrigin(request)),
      'access-control-allow-methods': allowedMethods,
    },
  })
}

const requestIdAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export function newRequestId(): string {
  return Array.from(randomBytes(10), byte => requestIdAlphabet[byte % requestIdAlphabet.length]).join('')
}

/** Adds the CORS, `server` and `x-request-id` headers to a response. */
export function withCommonHeaders(response: Response, request: Request, config: ConfigStore, version: VersionInfo, requestId: string): Response {
  const headers: Record<string, string> = {
    ...corsHeaders(config, requestOrigin(request)),
    'server': `${version.name}/${version.version}`,
    'x-request-id': requestId,
  }
  try {
    for (const [name, value] of Object.entries(headers)) {
      response.headers.set(name, value)
    }
    return response
  }
  catch {
    // responses with immutable headers (e.g. from fetch) are copied
    const copy = new Response(response.body, response)
    for (const [name, value] of Object.entries(headers)) {
      copy.headers.set(name, value)
    }
    return copy
  }
}
