/**
 * Dates outside of documents (e.g. `Version.builtAt`, `LoginResult.expirationDate`) are written like `java.time.Instant.toString`:
 * ISO-8601 in UTC, milliseconds only when they are not zero.
 */
export function instantString(date: Date): string {
  return date.toISOString().replace('.000Z', 'Z')
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(body), { ...init, headers })
}
