import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { apis, loginToken, request } from './setup/target'

// new in plan 02 phase 3 (no Scala suite): cursor paging with `after` and `x-pagination-next` on the document and file lists

const suffix = randomBytes(3).toString('hex')
const collection = `cursorPaging_${suffix}`
const bucket = `cursorPaging_${suffix}`
const Total = 1000
let adminToken: string

const admin = (method: string, path: string, body?: unknown) => call(adminToken, method, path, body)
const bucketPath = (rest: string) => `/mongodb/buckets/${encodeURIComponent(bucket)}${rest}`

/** Follows `x-pagination-next` from the first page (`after=`) to the last; `fetchPage` gets the cursor URL-encoded. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the body of `call` is untyped JSON
type Item = Record<string, any>

async function walk(fetchPage: (after: string) => Promise<{ status: number, headers: Headers, body: Item[] }>) {
  const items: Item[] = []
  let after: string | null = ''
  while (after !== null) {
    const response = await fetchPage(encodeURIComponent(after))
    expect(response.status).toBe(200)
    expect(response.headers.get('x-pagination-current-page')).toBeNull()
    items.push(...response.body)
    after = response.headers.get('x-pagination-next')
    expect(items.length).toBeLessThanOrEqual(Total)
  }
  return items
}

beforeAll(async () => {
  adminToken = await loginToken()
  await admin('PUT', documentsPath(collection, '/many/insert'), Array.from({ length: Total }, (_, index) => ({ n: index, group: index % 5, name: `doc${index}` })))
  for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']) {
    const form = new FormData()
    form.append('file', new Blob([name]), name)
    expect((await request(bucketPath('/files'), { method: 'PUT', headers: { authorization: `Bearer ${adminToken}` }, body: form })).status).toBe(200)
  }
})

afterAll(async () => {
  await admin('DELETE', bucketPath(''))
  await admin('DELETE', `/mongodb/collections/${collection}`)
})

describe('cursor paging', () => {
  const byGroup = (items: Array<{ n: number, group: number }>) => [...items].sort((a, b) => a.group - b.group || 0)

  it('GET walks every document exactly once, ties on the sort field included', async () => {
    const items = await walk(after => admin('GET', documentsPath(collection, `?sort=group&rowsPerPage=77&after=${after}`)))
    expect(items).toHaveLength(Total)
    expect(new Set(items.map(item => item.n)).size).toBe(Total)
    expect(items.map(item => item.group)).toEqual(byGroup(items).map(item => item.group))
  })

  it('POST find and search give the same pages as GET', async () => {
    const viaGet = await walk(after => admin('GET', documentsPath(collection, `?filter=group:3&sort=-n&projection=name&rowsPerPage=50&after=${after}`)))
    const viaFind = await walk(after => admin('POST', documentsPath(collection, `?rowsPerPage=50&after=${after}`), { filter: { group: 3 }, sort: { n: -1 }, projection: { name: 1 } }))
    const viaSearch = await walk(after => admin('POST', documentsPath(collection, `/search?rowsPerPage=50&after=${after}`), { filter: 'group:3', sort: ['-n'], projection: ['name'] }))
    expect(viaGet).toHaveLength(200)
    expect(viaGet[0].name).toBe('doc998')
    expect(Object.keys(viaGet[0]).sort()).toEqual(['_id', 'name'])
    expect(viaFind).toEqual(viaGet)
    expect(viaSearch).toEqual(viaGet)
  })

  it('counts like the page paging and keeps the count headers optional', async () => {
    const counted = await admin('GET', documentsPath(collection, '?filter=group:1&rowsPerPage=30&after='))
    expect([counted.headers.get('x-pagination-count-rows'), counted.headers.get('x-pagination-count-pages')]).toEqual(['200', '7'])
    const uncounted = await admin('GET', documentsPath(collection, '?filter=group:1&rowsPerPage=30&after=&count=none'))
    expect(uncounted.headers.get('x-pagination-count-rows')).toBeNull()
    expect(uncounted.headers.get('x-pagination-next')).not.toBeNull()
  })

  it('the generated client starts with an empty cursor and follows the header', async () => {
    const api = apis({ accessToken: adminToken }).documentApi
    const names: string[] = []
    let after: string | null = ''
    while (after !== null) {
      const response = await api.listDocumentsRaw({ collectionName: collection, filter: 'group:4', sort: ['n'], rowsPerPage: 64, after })
      names.push(...(await response.value()).map(document => String(document.name)))
      after = response.raw.headers.get('x-pagination-next')
    }
    expect(names).toHaveLength(200)
    expect(names.slice(0, 2)).toEqual(['doc4', 'doc9'])
  })

  it('files: GET and POST walk the bucket', async () => {
    const viaGet = await walk(after => admin('GET', bucketPath(`/files?rowsPerPage=2&after=${after}&sort=${encodeURIComponent('{"filename":-1}')}`)))
    const viaPost = await walk(after => admin('POST', bucketPath(`/files?rowsPerPage=2&after=${after}`), { filter: {}, sort: { filename: -1 }, projection: {} }))
    expect(viaGet.map(file => file.filename)).toEqual(['e.txt', 'd.txt', 'c.txt', 'b.txt', 'a.txt'])
    expect(viaPost).toEqual(viaGet)
  })

  it('refuses page together with after, a broken cursor and a cursor of another sort', async () => {
    const both = await admin('GET', documentsPath(collection, '?page=2&after='))
    expect(both.status).toBe(400)
    const broken = await admin('GET', documentsPath(collection, '?after=nonsense'))
    expect([broken.status, broken.headers.get('x-error-code')]).toEqual([400, '4001'])
    const first = await admin('GET', documentsPath(collection, '?sort=n&rowsPerPage=10&after='))
    const next = encodeURIComponent(first.headers.get('x-pagination-next')!)
    expect((await admin('GET', documentsPath(collection, `?sort=-n&rowsPerPage=10&after=${next}`))).status).toBe(400)
    expect((await admin('GET', bucketPath('/files?page=1&after='))).status).toBe(400)
  })

  it('exposes the next cursor to browsers', async () => {
    const response = await request(documentsPath(collection, '?after=&rowsPerPage=1'), { headers: { authorization: `Bearer ${adminToken}`, origin: 'http://localhost:8080' } })
    expect(response.headers.get('access-control-expose-headers')).toContain('x-pagination-next')
  })
})
