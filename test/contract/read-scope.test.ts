import { randomBytes } from 'node:crypto'
import { createHooks } from 'hookable'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { WriteInterceptorPayloads } from '@sfxcode/mongocamp-server-core'
import { connectHooks } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.3.0 (plan 04 phase 4): `document:beforeRead` scopes every read of documents and the target of every write; a hook hides the
// documents with `hidden: true`, and no route may show them

/**
 * Every route of a collection, classified. A new route fails the guard test until it is added here — and a route that reads documents
 * must use `readScope` (then it belongs to `scopedReads` and gets a check below).
 */
const scopedReads = new Set([
  'GET /mongodb/collections/:collectionName/documents',
  'POST /mongodb/collections/:collectionName/documents',
  'GET /mongodb/collections/:collectionName/documents/count',
  'POST /mongodb/collections/:collectionName/documents/count',
  'POST /mongodb/collections/:collectionName/documents/search',
  'GET /mongodb/collections/:collectionName/documents/export',
  'POST /mongodb/collections/:collectionName/documents/export',
  'GET /mongodb/collections/:collectionName/documents/:documentId',
  'POST /mongodb/collections/:collectionName/aggregate',
  'POST /mongodb/collections/:collectionName/distinct/:field',
  'GET /mongodb/collections/:collectionName/fields',
  'GET /mongodb/collections/:collectionName/fields/detail',
  'GET /mongodb/collections/:collectionName/schema',
  'GET /mongodb/collections/:collectionName/schema/analysis',
  'GET /mongodb/collections/:collectionName/schema/validator',
  'GET /mongodb/collections/:collectionName/documents/:documentId/history',
  'GET /mongodb/collections/:collectionName/documents/watch',
  // 2.10.0: declared views run through the aggregation of the service (scoped like aggregate)
  'POST /mongodb/collections/:collectionName/views/:viewName',
])
const scopedWrites = new Set([
  'DELETE /mongodb/collections/:collectionName/documents/:documentId',
  'PATCH /mongodb/collections/:collectionName/documents/:documentId',
  'PATCH /mongodb/collections/:collectionName/documents/:documentId/partial',
  'PATCH /mongodb/collections/:collectionName/documents/many/update',
  'DELETE /mongodb/collections/:collectionName/documents/many/delete',
  'POST /mongodb/collections/:collectionName/documents/:documentId/restore',
  // 2.11.0: restore of a version and the drafts routes act on the target of the write scope
  'POST /mongodb/collections/:collectionName/documents/:documentId/history/:auditId/restore',
  'POST /mongodb/collections/:collectionName/documents/:documentId/publish',
  'POST /mongodb/collections/:collectionName/documents/:documentId/unpublish',
  'POST /mongodb/collections/:collectionName/documents/:documentId/discard-draft',
])
/** Routes that do not read documents (inserts, indexes, options) or act on the whole collection with the administrate grant. */
const notScoped = new Set([
  'GET /mongodb/collections/:collectionName', // information and counts of the collection (administration)
  'PUT /mongodb/collections/:collectionName',
  'DELETE /mongodb/collections/:collectionName',
  'POST /mongodb/collections/:collectionName/rename',
  'POST /mongodb/collections/:collectionName/copy',
  'DELETE /mongodb/collections/:collectionName/clear',
  'GET /mongodb/collections/:collectionName/options',
  'PATCH /mongodb/collections/:collectionName/options',
  'PUT /mongodb/collections/:collectionName/documents',
  'PUT /mongodb/collections/:collectionName/documents/many/insert',
  'POST /mongodb/collections/:collectionName/documents/import',
  'GET /mongodb/collections/:collectionName/history', // audit records (administrate grant)
  'GET /mongodb/collections/:collectionName/declaration', // the behaviours, no documents
])

describe.runIf(isInProcess())('read scope', () => {
  const collection = `read_scope_${randomBytes(3).toString('hex')}`
  const base = `/mongodb/collections/${collection}`
  const hiddenId = new ObjectId()
  const visibleId = new ObjectId()
  const operations: string[] = []
  let server: ExtraServer
  let token: string
  let stop: () => void

  const call = (method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = async (response: Response) => {
    expect(response.status).toBe(200)
    return response.json()
  }

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    // as a Nitro plugin of an application would do it
    const hooks = createHooks<Record<string, (event: WriteInterceptorPayloads['document:beforeRead']) => void>>()
    hooks.hook('mongocamp:document:beforeRead', (event) => {
      if (event.collectionName === collection) {
        operations.push(event.operation)
        event.scopes.push({ hidden: { $ne: true } })
      }
    })
    stop = await connectHooks(server.core, hooks)
    await withDatabase(db => db.collection(collection).insertMany([
      { _id: visibleId, name: 'visible', kind: 'a', secretField: 'shown' },
      { _id: hiddenId, name: 'hidden', kind: 'b', hidden: true, onlyHidden: 1 },
    ]))
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    stop?.()
    await withDatabase(db => db.collection(collection).drop().catch(() => false))
    await server?.close()
  })

  it('knows every route of a collection (a new route has to be classified, a reading one scoped)', () => {
    const routes = server.core.routes().filter(route => route.includes('/mongodb/collections/:collectionName'))
    const unclassified = routes.filter(route => !scopedReads.has(route) && !scopedWrites.has(route) && !notScoped.has(route) && !route.includes('/index'))
    expect(unclassified).toEqual([])
    // and the other way round: every classified route exists (the list is not empty by accident)
    expect(routes).toEqual(expect.arrayContaining([...scopedReads, ...scopedWrites, ...notScoped]))
  })

  it('hides the document on the list, find, search, count and export routes', async () => {
    const names = (documents: Array<{ name: string }>) => documents.map(document => document.name)
    expect(names(await json(await call('GET', `${base}/documents`)))).toEqual(['visible'])
    expect(names(await json(await call('GET', `${base}/documents?filter=name:hidden`)))).toEqual([])
    expect(names(await json(await call('POST', `${base}/documents`, { filter: {}, sort: {}, projection: {} })))).toEqual(['visible'])
    expect(names(await json(await call('POST', `${base}/documents/search`, { filter: '' })))).toEqual(['visible'])
    expect((await json(await call('GET', `${base}/documents/count`))).count).toBe(1)
    expect((await json(await call('POST', `${base}/documents/count`, { filter: 'kind:b' }))).count).toBe(0)
    const exported = await call('GET', `${base}/documents/export?format=ndjson`)
    expect((await exported.text()).trim().split('\n')).toHaveLength(1)
    const exportedByBody = await call('POST', `${base}/documents/export?format=csv`, { filter: '' })
    expect(await exportedByBody.text()).not.toContain('onlyHidden')
  })

  it('answers 404 for the hidden document', async () => {
    expect((await call('GET', `${base}/documents/${hiddenId.toHexString()}`)).status).toBe(404)
    expect((await call('GET', `${base}/documents/${visibleId.toHexString()}`)).status).toBe(200)
  })

  it('scopes aggregate, distinct and the schema routes', async () => {
    const aggregated = await json(await call('POST', `${base}/aggregate`, { pipeline: [{ stage: 'group', value: { _id: '$kind', n: { $sum: 1 } } }] }))
    expect(aggregated).toEqual([{ _id: 'a', n: 1 }])
    expect(await json(await call('POST', `${base}/distinct/kind`))).toEqual(['a'])
    expect(await json(await call('GET', `${base}/fields`))).not.toContain('onlyHidden')
    const detail = await json(await call('GET', `${base}/fields/detail`)) as Array<{ path: string }>
    expect(detail.map(field => field.path)).not.toContain('onlyHidden')
    expect(JSON.stringify(await json(await call('GET', `${base}/schema`)))).not.toContain('onlyHidden')
    expect(JSON.stringify(await json(await call('GET', `${base}/schema/analysis`)))).not.toContain('onlyHidden')
    expect(JSON.stringify(await json(await call('GET', `${base}/schema/validator`)))).not.toContain('onlyHidden')
  })

  it('does not let writes reach the hidden document', async () => {
    const id = hiddenId.toHexString()
    expect((await call('PATCH', `${base}/documents/${id}/partial`, { name: 'changed' })).status).toBe(404)
    expect((await call('PATCH', `${base}/documents/${id}`, { name: 'replaced' })).status).toBe(404)
    expect((await call('DELETE', `${base}/documents/${id}`)).status).toBe(404)
    expect((await json(await call('PATCH', `${base}/documents/many/update`, { filter: { kind: 'b' }, document: { name: 'many' } }))).modifiedCount).toBe(0)
    expect((await json(await call('DELETE', `${base}/documents/many/delete`, { kind: 'b' }))).deletedCount).toBe(0)
    expect(await withDatabase(db => db.collection(collection).findOne({ _id: hiddenId }))).toMatchObject({ name: 'hidden' })
  })

  it('tells the hook which kind of request it scopes', () => {
    expect(new Set(operations)).toEqual(new Set(['list', 'search', 'count', 'export', 'get', 'aggregate', 'distinct', 'schema', 'write']))
  })
})
