import type { H3Event } from 'h3'
import { getRouterParam } from 'h3'
import { MongocampError } from '../http/errors'

export function pathParam(event: H3Event, name: string): string {
  return getRouterParam(event, name, { decode: true }) ?? ''
}

export function queryParams(event: H3Event): URLSearchParams {
  return new URL(event.req.url).searchParams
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
