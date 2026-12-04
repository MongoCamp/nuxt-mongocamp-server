import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import type { StaticServer } from './setup/static-server'
import { startStaticServer } from './setup/static-server'
import { isInProcess } from './setup/target'

// 3.0.0 (plan 12 phase 19): Lucene filters too long for a URL go in the body — search, count, aggregate and export had it, many/update and
// many/delete take `{ "$lucene": "..." }`; scopes and the operator guard apply as to the query parameter

const items = defineMongocampCollection({
  name: 'body_items',
  schema: z.object({ name: z.string(), done: z.boolean().default(false) }),
  owner: true,
})

/** A Lucene filter of about 20 kB: `name:(n0 OR n1 OR ...)`. */
const longFilter = `name:(${Array.from({ length: 2500 }, (_, index) => `n${index}`).join(' OR ')})`

describe.runIf(isInProcess())('long filters in the request body', () => {
  let server: StaticServer
  const documents = '/mongodb/collections/body_items/documents'

  beforeAll(async () => {
    server = await startStaticServer('body_filter', { FILTER_OPERATORS_DENIED: ['$where', '$regex'] })
    await server.core.use(collections([items]))
    const ann = await server.token('ann')
    const bob = await server.token('bob')
    expect((await server.call(ann, 'PUT', `${documents}/many/insert`, [{ name: 'n1' }, { name: 'n2' }, { name: 'other' }])).status).toBe(200)
    expect((await server.call(bob, 'PUT', `${documents}/many/insert`, [{ name: 'n1' }])).status).toBe(200)
  })
  afterAll(async () => {
    await server?.close()
  })

  it('reads, counts and aggregates with a 20 kB filter in the body, in the caller\'s scope', async () => {
    expect(longFilter.length).toBeGreaterThan(20_000)
    const ann = await server.token('ann')
    const names = async (response: Response) => ((await response.json()) as Array<{ name: string }>).map(item => item.name).sort()
    expect(await names(await server.call(ann, 'POST', `${documents}/search`, { filter: longFilter }))).toEqual(['n1', 'n2'])
    expect(await (await server.call(ann, 'POST', `${documents}/count`, { filter: longFilter })).json()).toEqual({ count: 2 })
    expect(await names(await server.call(ann, 'POST', '/mongodb/collections/body_items/aggregate', { filter: longFilter, pipeline: [] }))).toEqual(['n1', 'n2'])
  })

  it('updates and deletes with $lucene in the body, refuses both inputs and denied operators alike', async () => {
    const ann = await server.token('ann')
    const updated = await server.call(ann, 'PATCH', `${documents}/many/update`, { filter: { $lucene: longFilter }, document: { $set: { done: true } } })
    expect(updated.status, await updated.clone().text()).toBe(200)
    // bob's n1 is outside ann's scope
    expect(await updated.json()).toMatchObject({ modifiedCount: 2 })
    expect((await server.call(ann, 'PATCH', `${documents}/many/update?filter=name:n1`, { filter: { $lucene: 'name:n2' }, document: { $set: { done: true } } })).status).toBe(400)
    expect((await server.call(ann, 'PATCH', `${documents}/many/update`, { filter: { $lucene: 'name:n1', name: 'x' }, document: { $set: { done: true } } })).status).toBe(400)
    // a wildcard is a $regex: denied in the body as in the query parameter
    expect((await server.call(ann, 'DELETE', `${documents}/many/delete?filter=name:n*`)).status).toBe(403)
    expect((await server.call(ann, 'DELETE', `${documents}/many/delete`, { $lucene: 'name:n*' })).status).toBe(403)
    const deleted = await server.call(ann, 'DELETE', `${documents}/many/delete`, { $lucene: longFilter })
    expect(deleted.status, await deleted.clone().text()).toBe(200)
    expect(await deleted.json()).toMatchObject({ deletedCount: 2 })
    const bob = await server.token('bob')
    expect(await (await server.call(bob, 'POST', `${documents}/count`, { filter: 'name:n1' })).json()).toEqual({ count: 1 })
  })
})
