import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { loginToken } from './setup/target'

// 2.5.0 (plan 06): every route reads its input through `http/input.ts`; a malformed value is a decode failure (400, code 4001) with the
// name of the value, never a 500 or a silent default.

const collection = `inputErrors_${randomBytes(4).toString('hex')}`
let token: string

beforeAll(async () => {
  token = await loginToken()
  expect((await call(token, 'PUT', documentsPath(collection), { n: 1 })).status).toBe(200)
})

afterAll(async () => {
  await call(token, 'DELETE', `/mongodb/collections/${collection}`)
})

describe('malformed input answers 400 / 4001', () => {
  it.each<[string, string, unknown?]>([
    ['GET', documentsPath(collection, '?page=abc')],
    ['GET', documentsPath(collection, '?rowsPerPage=1.5')],
    ['GET', documentsPath(collection, '?filterCaseInsensitive=maybe')],
    ['POST', documentsPath(collection), '{"filter": '],
    ['PUT', documentsPath(collection), 'not json'],
    ['PUT', documentsPath(collection), ''],
    ['DELETE', documentsPath(collection, '/many/delete'), '{"a": '],
    ['PATCH', documentsPath(collection, '/many/update'), '{"document": 5'],
    ['PUT', `/mongodb/collections/${collection}_new`, '{"capped": '],
    ['PUT', `/mongodb/collections/${collection}/index`, '[1,'],
    ['PUT', `/mongodb/collections/${collection}/index/field/n/text`, '{"defaultLanguage": '],
    ['POST', '/auth/login', '{"userId": '],
  ])('%s %s', async (method, path, body) => {
    const response = await call(token, method, path, body)
    expect(response.status).toBe(400)
    expect(response.headers.get('x-error-code')).toBe('4001')
    expect(response.headers.get('x-error-message')).toMatch(/^Invalid value for: (body|query parameter \w+)$/)
  })

  it('an optional body may be empty', async () => {
    // many/delete without body: every document (the Scala behaviour); PUT collection without body: default options
    expect((await call(token, 'PUT', `/mongodb/collections/${collection}_empty`, '')).status).toBe(200)
    await call(token, 'DELETE', `/mongodb/collections/${collection}_empty`)
  })
})
