import type { Middleware, ResponseContext } from '../api'

/**
 * JSON with integers beyond 2^53 kept exact (2.6.0). The API writes a Long as a plain number in relaxed Extended JSON; `JSON.parse` (and
 * so the generated client) rounds one beyond `Number.MAX_SAFE_INTEGER`. Here such an integer becomes `{ "$numberLong": "<digits>" }`
 * (canonical Extended JSON, `EJSON.deserialize` makes a `Long` of it); every other value is parsed as `JSON.parse` does.
 */
export function keepLongsInJson(text: string): string {
  let result = ''
  let copied = 0
  let position = 0
  while (position < text.length) {
    const char = text[position]!
    if (char === '"') {
      // skip the string, with its escapes
      position++
      while (position < text.length && text[position] !== '"') {
        position += text[position] === '\\' ? 2 : 1
      }
      position++
      continue
    }
    if (char === '-' || (char >= '0' && char <= '9')) {
      const match = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(text.slice(position, position + 400))
      const token = match?.[0] ?? char
      if (/^-?\d+$/.test(token) && !Number.isSafeInteger(Number(token))) {
        result += `${text.slice(copied, position)}{"$numberLong":"${token}"}`
        copied = position + token.length
      }
      position += token.length
      continue
    }
    position++
  }
  return copied === 0 ? text : result + text.slice(copied)
}

/** `JSON.parse` that keeps integers beyond 2^53 exact as `{ $numberLong }` (see `keepLongsInJson`). */
export function parseJsonKeepingLongs<T = unknown>(text: string): T {
  return JSON.parse(keepLongsInJson(text)) as T
}

/**
 * A middleware of the generated client (`new Configuration({ middleware: [keepLongsMiddleware] })`, or `createMongocampApis(configuration,
 * { keepLongs: true })`): JSON answers with integers beyond 2^53 reach the client with them as `{ $numberLong }` instead of rounded.
 */
export const keepLongsMiddleware: Middleware = {
  async post(context: ResponseContext): Promise<Response | undefined> {
    const { response } = context
    if (!(response.headers.get('content-type') ?? '').includes('json') || response.body === null) {
      return undefined
    }
    const text = await response.clone().text()
    const kept = keepLongsInJson(text)
    if (kept === text) {
      return undefined
    }
    return new Response(kept, { status: response.status, statusText: response.statusText, headers: response.headers })
  },
}
