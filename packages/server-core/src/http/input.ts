import type { H3Event } from 'h3'
import { ErrorCodes } from './error-codes'
import { getRouterParam } from 'h3'
import { decodeAnyObject, parseJsonBody } from '../bson/json'
import { convertFields } from '../bson/request'
import { ConfigKeys } from '../config/definitions'
import type { ConfigStore } from '../config/store'
import type { ConvertOptions } from '../lucene'
import { isTimeZone } from '../lucene'
import { MongocampError } from './errors'

/**
 * The input of a request, read in one place: path parameters, query parameters and the body. Every reader answers a decode failure
 * (400, code 4001) for a value that does not fit, never a silent default or a 500.
 *
 * The body is read as text and parsed by `parseJsonBody` (large integers stay exact, Extended JSON wrappers are converted later), not by
 * h3's `readBody` / `readValidatedBody`, which would lose the precision of 64 bit integers. The query is read from `event.url` (parsed
 * once by h3) as `URLSearchParams`: repeated parameters (`expand=a&expand=b`) stay a list, unlike h3's `getQuery`.
 */

/** A path parameter of the route, URL-decoded; an empty value is a decode failure. */
export function pathParam(event: H3Event, name: string): string {
  const value = getRouterParam(event, name, { decode: true })
  if (value === undefined || value === '') {
    throw MongocampError.decodeFailure(`path parameter ${name}`)
  }
  return value
}

export function queryParams(event: H3Event): URLSearchParams {
  return event.url.searchParams
}

/** An optional whole number of the query; another value is a decode failure (400 / 4001). */
export function intQuery(params: URLSearchParams, name: string): number | undefined {
  const raw = params.get(name)
  if (raw === null || raw === '') {
    return undefined
  }
  const value = /^[+-]?\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN
  if (!Number.isSafeInteger(value) || Math.abs(value) > 2_147_483_647) {
    throw MongocampError.decodeFailure(`query parameter ${name}`)
  }
  return value
}

/** A boolean of the query (`true` / `false`), the default without it; another value is a decode failure. */
export function booleanQuery(params: URLSearchParams, name: string, defaultValue: boolean): boolean {
  const raw = params.get(name)
  if (raw === null || raw === '') {
    return defaultValue
  }
  const normalized = raw.trim().toLowerCase()
  if (normalized !== 'true' && normalized !== 'false') {
    throw MongocampError.decodeFailure(`query parameter ${name}`)
  }
  return normalized === 'true'
}

/**
 * The options of a Lucene filter: `filterCaseInsensitive=true` makes wildcards and prefixes ignore the case (the default before 2.0.0),
 * `FILTER_TIME_ZONE` is the time zone of dates without offset (UTC by default; 1.x used the time zone of the process). An unknown time
 * zone name is a configuration error of the server (500). `idFields` are the declared refs of the collection (2.6.0, their 24-hex terms also
 * match the `ObjectId`).
 */
export function filterOptions(params: URLSearchParams, config: ConfigStore, idFields: Iterable<string> = []): ConvertOptions {
  const timeZone = config.string(ConfigKeys.FilterTimeZone)
  if (!isTimeZone(timeZone)) {
    throw new MongocampError(`${ConfigKeys.FilterTimeZone} is no time zone: ${timeZone}`, 500)
  }
  return { caseInsensitive: booleanQuery(params, 'filterCaseInsensitive', false), timeZone, idFields }
}

declare module 'h3' {
  interface H3EventContext {
    /** `BODY_MAX_BYTES` of the server (2.5.0), set for every request by the app (`server.ts`); 0 or missing: no limit. */
    mongocampBodyMaxBytes?: number
  }
}

function tooLarge(): MongocampError {
  return new MongocampError('the body of the request is greater than BODY_MAX_BYTES', 413, ErrorCodes.bodyTooLarge)
}

/**
 * The request body as text, at most `BODY_MAX_BYTES` (413 beyond): a `content-length` over the limit is refused before reading, a body
 * without one is read until the limit and then cancelled.
 */
export async function readText(event: H3Event): Promise<string> {
  const max = event.context.mongocampBodyMaxBytes ?? 0
  if (max <= 0 || event.req.body === null) {
    return event.req.text()
  }
  const declared = Number(event.req.headers.get('content-length') ?? Number.NaN)
  if (declared > max) {
    throw tooLarge()
  }
  const reader = event.req.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      return text + decoder.decode()
    }
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => undefined)
      throw tooLarge()
    }
    text += decoder.decode(value, { stream: true })
  }
}

/** The request body as JSON (large integers exact); an empty or malformed body is a decode failure of the body (400, code 4001). */
export async function readJson(event: H3Event): Promise<unknown> {
  const text = await readText(event)
  if (text.trim() === '') {
    throw MongocampError.decodeFailure('body')
  }
  return parseJsonBody(text)
}

/** An optional JSON body: `undefined` when the body is empty, else like `readJson`. */
export async function readOptionalJson(event: H3Event): Promise<unknown> {
  const text = await readText(event)
  return text.trim() === '' ? undefined : parseJsonBody(text)
}

/** A body that is a document or filter (`Map[String, Any]`): decoded like the Scala server and with the Extended JSON wrappers converted. */
export async function readDocumentBody(event: H3Event): Promise<Record<string, unknown>> {
  return convertFields(decodeAnyObject(await readJson(event)))
}
