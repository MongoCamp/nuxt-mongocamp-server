import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { bearer, isInProcess, loginToken, request, startExtraServer } from './setup/target'

// 2.5.0 (plan 06): FILTER_OPERATORS_DENIED ($where, $function, $accumulator by default) in every filter, projection and update of a client
// given as JSON (export and the GET routes take Lucene filters, which cannot express them)

const collection = `operatorGuard_${randomBytes(4).toString('hex')}`
const where = { $where: 'true' }
const fn = { $expr: { $function: { body: 'function() { return true }', args: [], lang: 'js' } } }
let token: string

beforeAll(async () => {
  token = await loginToken()
  expect((await call(token, 'PUT', documentsPath(collection, '/many/insert'), [{ n: 1 }, { n: 2 }])).status).toBe(200)
})

afterAll(async () => {
  await call(token, 'DELETE', `/mongodb/collections/${collection}`)
})

describe('denied operators in client filters', () => {
  it.each<[string, string, string, unknown]>([
    ['find', 'POST', '', { filter: where, sort: {}, projection: {} }],
    ['find with $function in $expr', 'POST', '', { filter: fn, sort: {}, projection: {} }],
    ['find with $function in the projection', 'POST', '', { filter: {}, sort: {}, projection: { x: { $function: { body: 'function() { return 1 }', args: [], lang: 'js' } } } }],
    ['many/update filter', 'PATCH', '/many/update', { filter: where, document: { a: 1 } }],
    ['many/delete', 'DELETE', '/many/delete', where],
  ])('%s answers 403 / 4031', async (_name, method, path, body) => {
    const response = await call(token, method, documentsPath(collection, path), body)
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-code')).toBe('4031')
    expect(response.headers.get('x-error-message')).toMatch(/the operator \$(where|function) is not allowed in a filter/)
  })

  it('also in the JSON filter and projection of the file list of a bucket (GET and POST)', async () => {
    const bucket = `/mongodb/buckets/${collection}/files`
    for (const response of [
      await call(token, 'GET', `${bucket}?filter=${encodeURIComponent(JSON.stringify(where))}`),
      await call(token, 'POST', bucket, { filter: where, sort: {}, projection: {} }),
      await call(token, 'POST', bucket, { filter: {}, sort: {}, projection: { x: { $function: { body: 'function() { return 1 }', args: [], lang: 'js' } } } }),
    ]) {
      expect(response.status).toBe(403)
      expect(response.headers.get('x-error-code')).toBe('4031')
    }
  })

  it('leaves the documents alone', async () => {
    const response = await call(token, 'POST', documentsPath(collection), { filter: {}, sort: {}, projection: {} })
    expect(response.body).toHaveLength(2)
  })

  it('a filter without them works as before', async () => {
    expect((await call(token, 'POST', documentsPath(collection), { filter: { n: { $gt: 1 } }, sort: {}, projection: {} })).body).toHaveLength(1)
  })

  it.runIf(isInProcess())('applies to the server collection too, also for the system user', async () => {
    const server = await startExtraServer({})
    try {
      await expect(server.core.collection(collection, { user: 'system' }).find({ filter: where })).rejects.toMatchObject({ status: 403, code: 4031 })
      await expect(server.core.collection(collection, { user: 'system' }).updateMany(where, { a: 1 })).rejects.toMatchObject({ status: 403, code: 4031 })
    }
    finally {
      await server.close()
    }
  })

  it.runIf(isInProcess())('an empty FILTER_OPERATORS_DENIED allows them again', async () => {
    const server = await startExtraServer({ FILTER_OPERATORS_DENIED: [] })
    try {
      const extraToken = await loginToken(undefined, server.baseUrl)
      const response = await request(documentsPath(collection), { method: 'POST', headers: { ...bearer(extraToken), 'content-type': 'application/json' }, body: JSON.stringify({ filter: { $where: 'this.n === 2' }, sort: {}, projection: {} }) }, server.baseUrl)
      // MongoDB itself may refuse server-side JavaScript (security.javascriptEnabled: false); either way the server did not refuse it
      expect(response.headers.get('x-error-code')).not.toBe('4031')
    }
    finally {
      await server.close()
    }
  })
})
