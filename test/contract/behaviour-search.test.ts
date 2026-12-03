import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.10.0 (plan 10 phase 14): the search behaviour — a managed text index, q on reads, relevance first, scoped like every read

describe.runIf(isInProcess())('behaviour search', () => {
  const suffix = randomBytes(3).toString('hex')
  const articles = `search_articles_${suffix}`
  const plain = `search_plain_${suffix}`
  let server: ExtraServer
  let token: string

  const get = async (path: string) => {
    const response = await fetch(`${server.baseUrl}/mongodb/collections/${path}`, { headers: bearer(token) })
    return { status: response.status, body: await response.json() }
  }
  const titles = async (query: string) => ((await get(`${articles}/documents?${query}`)).body as Array<{ title: string }>).map(document => document.title)

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    await server.core.use(collections([
      defineMongocampCollection({
        name: articles,
        schema: z.looseObject({ _id: z.instanceof(ObjectId).optional(), title: z.string() }),
        search: { fields: { title: 10, body: 1 } },
        softDelete: true,
      }),
      defineMongocampCollection({ name: plain, schema: z.looseObject({ title: z.string() }) }),
    ]))
    token = await loginToken(adminCredentials, server.baseUrl)
    await withDatabase(db => db.collection(articles).insertMany([
      { title: 'Cooking pasta', body: 'water and salt', kind: 'food' },
      { title: 'Gardening', body: 'pasta is not a plant, but basil is', kind: 'garden' },
      { title: 'Travel', body: 'trains and planes', kind: 'travel' },
      { title: 'Old pasta', body: 'deleted', kind: 'food', deletedAt: new Date() },
    ]))
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      await db.collection(articles).drop().catch(() => false)
      await db.collection(plain).drop().catch(() => false)
    })
    await server?.close()
  })

  it('creates the text index with weights and language', async () => {
    const indexes = await withDatabase(db => db.collection(articles).indexes())
    const text = indexes.find(index => index.name === 'mongocamp_idx_search')
    expect(text).toMatchObject({ weights: { title: 10, body: 1 }, default_language: 'english' })
    const declaration = (await get(`${articles}/declaration`)).body
    expect(declaration.search).toEqual({ fields: { title: 10, body: 1 }, language: 'english' })
    expect(declaration.indexes).toContainEqual(expect.objectContaining({ name: 'mongocamp_idx_search', origin: 'search' }))
  })

  it('finds by words, the heavier field first, without soft-deleted documents', async () => {
    expect(await titles('q=pasta')).toEqual(['Cooking pasta', 'Gardening'])
    // stemming: planes → plane
    expect(await titles('q=plane')).toEqual(['Travel'])
    expect(await titles(`q=pasta&filter=${encodeURIComponent('kind:garden')}`)).toEqual(['Gardening'])
    expect(await titles('q=pasta&sort=-title')).toEqual(['Gardening', 'Cooking pasta'])
    expect((await get(`${articles}/documents/count?q=pasta`)).body.count).toBe(2)
  })

  it('refuses q on a collection without search', async () => {
    const response = await get(`${plain}/documents?q=pasta`)
    expect(response.status).toBe(400)
    expect(response.body.msg).toContain('has no full-text search')
  })

  it('searches in server code', async () => {
    const found = await server.core.collection<{ title: string }>(articles, { user: 'system' }).find({ q: 'basil' })
    expect(found.map(document => document.title)).toEqual(['Gardening'])
  })

  it('refuses a declared text index next to search', () => {
    expect(() => defineMongocampCollection({ name: 'x', schema: z.object({ a: z.string() }), search: ['a'], indexes: [{ fields: { a: 'text' } }] }))
      .toThrow(/search manages the text index/)
  })
})
