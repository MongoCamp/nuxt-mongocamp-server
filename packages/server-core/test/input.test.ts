import type { H3Event } from 'h3'
import { H3 } from 'h3'
import { describe, expect, it } from 'vitest'
import { booleanQuery, intQuery, pathParam, queryParams, readJson, readOptionalJson } from '../src/http/input'
import { MongocampError } from '../src/http/errors'

/** Runs `read` inside a handler of a real h3 app and answers its result, or the error it threw. */
async function inHandler<T>(request: Request, route: string, read: (event: H3Event) => Promise<T> | T): Promise<T | MongocampError> {
  let result: T | MongocampError | undefined
  const app = new H3({ silent: true })
  app.all(route, async (event) => {
    try {
      result = await read(event)
    }
    catch (error) {
      result = error as MongocampError
    }
    return ''
  })
  await app.fetch(request)
  return result as T | MongocampError
}

const decodeFailure = (what: string) => expect.objectContaining({ status: 400, code: 4001, message: `Invalid value for: ${what}` })

describe('path parameters', () => {
  it('are URL-decoded', async () => {
    expect(await inHandler(new Request('http://x/c/a%20b'), '/c/:name', event => pathParam(event, 'name'))).toBe('a b')
  })

  it('an empty or missing parameter is a decode failure, not an empty text', () => {
    const event = { context: { params: { name: '' } } } as unknown as H3Event
    expect(() => pathParam(event, 'name')).toThrow(MongocampError)
    expect(() => pathParam(event, 'name')).toThrowError('Invalid value for: path parameter name')
    expect(() => pathParam(event, 'other')).toThrowError('Invalid value for: path parameter other')
  })
})

describe('query parameters', () => {
  const params = (query: string) => new URLSearchParams(query)

  it('keep repeated values', async () => {
    expect(await inHandler(new Request('http://x/q?expand=a&expand=b'), '/q', event => queryParams(event).getAll('expand'))).toEqual(['a', 'b'])
  })

  it('whole numbers: missing or empty is undefined, anything else but an int32 is a decode failure', () => {
    expect(intQuery(params(''), 'n')).toBeUndefined()
    expect(intQuery(params('n='), 'n')).toBeUndefined()
    expect(intQuery(params('n=42'), 'n')).toBe(42)
    expect(intQuery(params('n=-7'), 'n')).toBe(-7)
    for (const bad of ['abc', '1.5', '1e3', '2147483648', 'NaN']) {
      expect(() => intQuery(params(`n=${bad}`), 'n'), bad).toThrowError('Invalid value for: query parameter n')
    }
  })

  it('booleans: true / false in any case, the default without, anything else a decode failure', () => {
    expect(booleanQuery(params(''), 'b', true)).toBe(true)
    expect(booleanQuery(params('b=TRUE'), 'b', false)).toBe(true)
    expect(booleanQuery(params('b=false'), 'b', true)).toBe(false)
    expect(() => booleanQuery(params('b=yes'), 'b', false)).toThrowError('Invalid value for: query parameter b')
  })
})

describe('the body', () => {
  const put = (body: string) => new Request('http://x/b', { method: 'PUT', body })

  it('is JSON with exact large integers', async () => {
    expect(await inHandler(put('{"a": 9007199254740993}'), '/b', readJson)).toEqual({ a: 9007199254740993n })
  })

  it('an empty or malformed required body is a decode failure', async () => {
    expect(await inHandler(put(''), '/b', readJson)).toEqual(decodeFailure('body'))
    expect(await inHandler(put('{"a": '), '/b', readJson)).toEqual(decodeFailure('body'))
  })

  it('an optional body may be empty, a malformed one is still a decode failure', async () => {
    expect(await inHandler(put('  '), '/b', readOptionalJson)).toBeUndefined()
    expect(await inHandler(put('[1,'), '/b', readOptionalJson)).toEqual(decodeFailure('body'))
  })
})
