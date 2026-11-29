import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { loginToken, request } from './setup/target'

// new in plan 02 phase 2 (no Scala suite): query parameter `count=exact|none` on the paged list, search, aggregation and file routes

const suffix = randomBytes(3).toString('hex')
const collection = `countModes_${suffix}`
const bucket = `countModes_${suffix}`
let adminToken: string

const admin = (method: string, path: string, body?: unknown) => call(adminToken, method, path, body)
const bucketPath = (rest: string) => `/mongodb/buckets/${encodeURIComponent(bucket)}${rest}`
const countHeaders = (headers: Headers) => [headers.get('x-pagination-count-rows'), headers.get('x-pagination-count-pages')]
const pageHeaders = (headers: Headers) => [headers.get('x-pagination-rows-per-page'), headers.get('x-pagination-current-page')]

beforeAll(async () => {
  adminToken = await loginToken()
  await admin('PUT', documentsPath(collection, '/many/insert'), Array.from({ length: 25 }, (_, index) => ({ name: `doc${index + 1}`, n: index, group: index % 2 === 0 ? 'even' : 'odd' })))
  for (const name of ['a.txt', 'b.txt', 'c.txt']) {
    const form = new FormData()
    form.append('file', new Blob([name]), name)
    const response = await request(bucketPath('/files'), { method: 'PUT', headers: { authorization: `Bearer ${adminToken}` }, body: form })
    expect(response.status).toBe(200)
  }
})

afterAll(async () => {
  await admin('DELETE', bucketPath(''))
  await admin('DELETE', `/mongodb/collections/${collection}`)
})

describe('count modes', () => {
  const documentRoutes = (query: string) => [
    admin('GET', documentsPath(collection, `?filter=group:odd&sort=n&rowsPerPage=5&page=2${query}`)),
    admin('POST', documentsPath(collection, `?rowsPerPage=5&page=2${query}`), { filter: { group: 'odd' }, sort: { n: 1 }, projection: {} }),
    admin('POST', documentsPath(collection, `/search?rowsPerPage=5&page=2${query}`), { filter: 'group:odd', sort: ['n'], projection: [] }),
  ]

  it('documents: exact is the default, none gives the same page without the count headers', async () => {
    for (const [index, exact] of (await Promise.all(documentRoutes('&count=exact'))).entries()) {
      const implicit = (await Promise.all(documentRoutes('')))[index]!
      const none = (await Promise.all(documentRoutes('&count=none')))[index]!
      expect(countHeaders(exact.headers)).toEqual(['12', '3'])
      expect(countHeaders(implicit.headers)).toEqual(['12', '3'])
      expect(countHeaders(none.headers)).toEqual([null, null])
      expect(pageHeaders(none.headers)).toEqual(['5', '2'])
      expect(none.body.map((document: { n: number }) => document.n)).toEqual([11, 13, 15, 17, 19])
      expect(none.body).toEqual(exact.body)
    }
  })

  it('documents without a filter count the whole collection', async () => {
    const response = await admin('GET', documentsPath(collection, '?rowsPerPage=10'))
    expect(countHeaders(response.headers)).toEqual(['25', '3'])
  })

  it('aggregation and distinct: none drops the count', async () => {
    const pipeline = { pipeline: [{ stage: 'match', value: { group: 'even' } }, { stage: 'sort', value: { n: 1 } }] }
    const exact = await admin('POST', `/mongodb/collections/${collection}/aggregate?rowsPerPage=4&page=2`, pipeline)
    const none = await admin('POST', `/mongodb/collections/${collection}/aggregate?rowsPerPage=4&page=2&count=none`, pipeline)
    expect(countHeaders(exact.headers)).toEqual(['13', '4'])
    expect(countHeaders(none.headers)).toEqual([null, null])
    expect(none.body).toEqual(exact.body)
    const distinct = await admin('POST', `/mongodb/collections/${collection}/distinct/group?count=none`)
    expect(countHeaders(distinct.headers)).toEqual([null, null])
    expect([...distinct.body].sort()).toEqual(['even', 'odd'])
  })

  it('files: none drops the count (GET and POST)', async () => {
    for (const response of [
      await admin('GET', bucketPath('/files?rowsPerPage=2&page=2&count=none')),
      await admin('POST', bucketPath('/files?rowsPerPage=2&page=2&count=none'), { filter: {}, sort: {}, projection: {} }),
    ]) {
      expect(response.status).toBe(200)
      expect(countHeaders(response.headers)).toEqual([null, null])
      expect(response.body).toHaveLength(1)
    }
    expect(countHeaders((await admin('GET', bucketPath('/files?rowsPerPage=2'))).headers)).toEqual(['3', '2'])
  })

  it('refuses an unknown count mode as decode failure', async () => {
    for (const response of [
      await admin('GET', documentsPath(collection, '?count=estimated')),
      await admin('POST', `/mongodb/collections/${collection}/aggregate?count=all`, { pipeline: [] }),
      await admin('GET', bucketPath('/files?count=maybe')),
    ]) {
      expect([response.status, response.headers.get('x-error-code')]).toEqual([400, '4001'])
    }
  })
})
