import { randomBytes } from 'node:crypto'
import { ConfigKeys } from '../config/definitions'
import type { ConfigStore } from '../config/store'
import type { VersionInfo } from '../context'

/**
 * Headers of every response (`CorsInterceptor`, `HeadersInterceptor` and the preflight route of `Server.scala`): the CORS headers, the
 * `server` header and a request id. Error responses get them too, so a browser can read the error.
 */

const allowedMethods = 'OPTIONS, POST, PUT, PATCH, GET, DELETE'

/** The origin of the request: the `origin` header, else the origin (scheme, host, port) of the `referer` — never its path. */
export function requestOrigin(request: Request): string | undefined {
  const origin = request.headers.get('origin')
  if (origin) {
    return origin
  }
  const referer = request.headers.get('referer')
  if (!referer) {
    return undefined
  }
  try {
    const { origin: refererOrigin } = new URL(referer)
    return refererOrigin === 'null' ? undefined : refererOrigin
  }
  catch {
    return undefined
  }
}

/**
 * The CORS headers for an origin (2.5.0, by the CORS spec):
 * - `CORS_ORIGINS_ALLOWED` empty: any origin, `*` **without** credentials (browsers refuse `*` together with credentials);
 * - an allowed origin: that origin, with credentials;
 * - any other origin: no `access-control-allow-origin` at all (before 2.5 the first allowed origin, which browsers refused as well).
 *
 * With a list the answer depends on the origin: `Vary: Origin`, so that caches keep one answer per origin.
 */
export function corsHeaders(config: ConfigStore, origin: string | undefined): Record<string, string> {
  const allowedOrigins = config.list(ConfigKeys.CorsOriginsAllowed).filter(entry => entry !== '')
  const common = {
    'access-control-allow-headers': config.list(ConfigKeys.CorsHeadersAllowed).join(','),
    'access-control-expose-headers': config.list(ConfigKeys.CorsHeadersExposed).join(','),
  }
  if (allowedOrigins.length === 0) {
    return { 'access-control-allow-origin': '*', ...common }
  }
  if (origin !== undefined && allowedOrigins.includes(origin)) {
    return { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'vary': 'Origin', ...common }
  }
  return { vary: 'Origin', ...common }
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
    // 2.5.0: SERVER_HEADER_ENABLED=false hides the name and version of the server
    ...(config.boolean(ConfigKeys.ServerHeaderEnabled) ? { server: `${version.name}/${version.version}` } : {}),
    'x-request-id': requestId,
  }
  // `Vary` is added to what the response already varies by (e.g. `Accept-Encoding`), every other header is set
  const apply = (target: Headers) => {
    for (const [name, value] of Object.entries(headers)) {
      const existing = name === 'vary' ? target.get('vary') : null
      target.set(name, existing && !existing.split(',').some(entry => entry.trim().toLowerCase() === 'origin') ? `${existing}, ${value}` : existing ?? value)
    }
  }
  try {
    apply(response.headers)
    return response
  }
  catch {
    // responses with immutable headers (e.g. from fetch) are copied
    const copy = new Response(response.body, response)
    apply(copy.headers)
    return copy
  }
}
