import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { InferDocument } from '../src'
import { defineMongocampCollection } from '../src'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 2.11.0 (plan 11 phases 5 and 6): a document back from its audit history, and the drafts behaviour

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'

async function reachable(): Promise<boolean> {
  const client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 1000 })
  try {
    await client.connect()
    return true
  }
  catch {
    return false
  }
  finally {
    await client.close()
  }
}

const notes = defineMongocampCollection({ name: 'notes', schema: z.object({ text: z.string(), tags: z.array(z.string()).optional() }), validation: 'error', audit: true, versioned: true, owner: { read: 'own' } })
const plain = defineMongocampCollection({ name: 'plain', schema: z.object({ text: z.string() }) })
const articles = defineMongocampCollection({
  name: 'articles',
  schema: z.object({ title: z.string().min(1), body: z.string().optional(), meta: z.object({ lang: z.string().optional(), level: z.number().optional() }).optional() }),
  validation: 'error',
  drafts: true,
  audit: true,
  timestamps: true,
  versioned: true,
  softDelete: true,
})

const roles = [
  { name: 'editor', isAdmin: false, collectionGrants: [{ name: '*', read: true, write: true, administrate: false, grantType: 'COLLECTION' as const }] },
  { name: 'reader', isAdmin: false, collectionGrants: [{ name: '*', read: true, write: false, administrate: false, grantType: 'COLLECTION' as const }] },
]

type Note = { _id: ObjectId, text: string, _v: number }
type Article = InferDocument<typeof articles> & { _id: ObjectId }

describe.runIf(await reachable())('restore from the audit history', () => {
  let server: TestServer

  beforeAll(async () => {
    server = await createMongocampTestServer({ collections: [notes, plain], roles, users: [{ id: 'ann', roles: ['editor'] }, { id: 'bob', roles: ['editor'] }] })
  })
  afterAll(async () => {
    await server?.close()
  })

  const historyOf = async (id: ObjectId) => {
    // the audit is written after the answer (events)
    await new Promise(resolve => setTimeout(resolve, 100))
    return (await server.core.collection('notes', { user: 'system' }).history(id)) as Array<{ _id: ObjectId, operation: string, after?: Note, restoredFrom?: ObjectId }>
  }

  it('puts a document back after three updates, as a new version, audited as restore', async () => {
    const ann = await server.as('ann')
    const notesOfAnn = ann.collection<Note>('notes')
    const { insertedIds } = await notesOfAnn.insert({ text: 'v1' } as never)
    const id = new ObjectId(insertedIds![0])
    for (const text of ['v2', 'v3', 'v4']) {
      await notesOfAnn.update((await notesOfAnn.findById(id))!, { text })
    }
    const history = await historyOf(id)
    const v2 = history.find(record => record.after?.text === 'v2')!
    const response = await ann.fetch(`/mongodb/collections/notes/documents/${id.toHexString()}/history/${v2._id.toHexString()}/restore`, { method: 'POST' })
    expect(response.status).toBe(200)
    expect(await notesOfAnn.findById(id)).toMatchObject({ text: 'v2', _v: 4 })
    const latest = (await historyOf(id))[0]!
    expect(latest).toMatchObject({ operation: 'restore', restoredFrom: v2._id })
    // the state before an entry
    await notesOfAnn.restoreVersion(id, v2._id, { state: 'before' })
    expect(await notesOfAnn.findById(id)).toMatchObject({ text: 'v1', _v: 5 })
    // an insert has no state before it
    const insert = (await historyOf(id)).find(record => record.operation === 'insert')!
    expect((await ann.fetch(`/mongodb/collections/notes/documents/${id.toHexString()}/history/${insert._id.toHexString()}/restore?state=before`, { method: 'POST' })).status).toBe(400)
  })

  it('brings a deleted document back, refuses documents outside the scope and collections without audit', async () => {
    const ann = await server.as('ann')
    const { insertedIds } = await ann.collection('notes').insert({ text: 'gone' })
    const id = new ObjectId(insertedIds![0])
    await ann.collection('notes').remove(id)
    const deleted = (await historyOf(id)).find(record => record.operation === 'delete')!
    await ann.collection('notes').restoreVersion(id, deleted._id, { state: 'before' })
    expect(await ann.collection<Note>('notes').findById(id)).toMatchObject({ text: 'gone' })
    // bob does not own the note: 404, as for a missing one
    const bob = await server.as('bob')
    const created = (await historyOf(id)).at(-1)!
    expect((await bob.fetch(`/mongodb/collections/notes/documents/${id.toHexString()}/history/${created._id.toHexString()}/restore`, { method: 'POST' })).status).toBe(404)
    // a record of another document
    const other = await ann.collection('notes').insert({ text: 'other' })
    expect((await ann.fetch(`/mongodb/collections/notes/documents/${other.insertedIds![0]}/history/${created._id.toHexString()}/restore`, { method: 'POST' })).status).toBe(404)
    const response = await ann.fetch(`/mongodb/collections/plain/documents/${id.toHexString()}/history/${created._id.toHexString()}/restore`, { method: 'POST' })
    expect(response.status).toBe(400)
  })
})

describe.runIf(await reachable())('drafts', () => {
  let server: TestServer

  beforeAll(async () => {
    server = await createMongocampTestServer({ collections: [articles], roles, users: [{ id: 'ed', roles: ['editor'] }, { id: 'rita', roles: ['reader'] }] })
  })
  afterAll(async () => {
    await server?.close()
  })

  it('types the fields of drafts', () => {
    expectTypeOf<Article['_status']>().toEqualTypeOf<'draft' | 'published'>()
    expectTypeOf<Article['publishedAt']>().toEqualTypeOf<Date | undefined>()
  })

  it('hides never-published documents from readers, editors see them with drafts=true', async () => {
    const ed = await server.as('ed')
    const rita = await server.as('rita')
    const { insertedIds } = await ed.collection('articles').insert({ title: 'Hello', _status: 'published' })
    const id = insertedIds![0]!
    expect(await server.core.context.database.db().collection('articles').findOne({ _id: new ObjectId(id) })).toMatchObject({ _status: 'draft' })
    expect((await rita.fetch(`/mongodb/collections/articles/documents/${id}`)).status).toBe(404)
    expect(await rita.collection('articles').count()).toBe(0)
    expect((await ed.fetch('/mongodb/collections/articles/documents')).status).toBe(200)
    expect(await (await ed.fetch('/mongodb/collections/articles/documents')).json()).toEqual([])
    const drafts = await (await ed.fetch('/mongodb/collections/articles/documents?drafts=true')).json() as Array<{ title: string, _status: string }>
    expect(drafts).toEqual([expect.objectContaining({ title: 'Hello', _status: 'draft' })])
    expect((await rita.fetch('/mongodb/collections/articles/documents?drafts=true')).status).toBe(403)
  })

  it('keeps edits of a published document in the working copy until publish', async () => {
    const ed = await server.as('ed')
    const rita = await server.as('rita')
    const editor = ed.collection<Article>('articles')
    const { insertedIds } = await editor.insert({ title: 'Launch', body: 'soon', meta: { lang: 'en', level: 1 } } as never)
    const id = insertedIds![0]!
    // validation runs on publish (and on writes)
    expect((await ed.fetch(`/mongodb/collections/articles/documents/${id}/publish`, { method: 'POST' })).status).toBe(200)
    const published = (await rita.collection<Article>('articles').findById(id))!
    expect(published).toMatchObject({ title: 'Launch', _status: 'published', publishedBy: 'ed', _v: 1 })
    expect(published.publishedAt).toBeInstanceOf(Date)

    await editor.update((await editor.findById(id, { drafts: true }))!, { body: 'now', meta: { lang: 'de' } } as never)
    // readers: the published state, never the working copy
    const read = await (await rita.fetch(`/mongodb/collections/articles/documents/${id}`)).json() as Record<string, unknown>
    expect(read).toMatchObject({ title: 'Launch', body: 'soon', meta: { lang: 'en', level: 1 } })
    expect(read._draft).toBeUndefined()
    expect((await rita.fetch('/mongodb/collections/articles/documents?filter=_draft.body:now')).status).toBe(403)
    // editors with drafts=true: the working copy
    expect(await editor.findById(id, { drafts: true })).toMatchObject({ title: 'Launch', body: 'now', meta: { lang: 'de', level: 1 } })
    expect(await editor.findById(id)).toMatchObject({ body: 'soon' })

    // a replace of a published document is a working copy too
    const copy = (await editor.findById(id, { drafts: true }))!
    await editor.replace(copy, { title: 'Launch day', body: 'now' } as never)
    expect(await rita.collection<Article>('articles').findById(id)).toMatchObject({ title: 'Launch', body: 'soon' })
    expect(await editor.findById(id, { drafts: true })).toMatchObject({ title: 'Launch day', body: 'now' })
    expect((await editor.findById(id, { drafts: true }))!.meta).toBeUndefined()

    await editor.publish(id)
    const after = (await rita.collection<Article>('articles').findById(id))!
    expect(after).toMatchObject({ title: 'Launch day', body: 'now', _status: 'published' })
    expect(after.meta).toBeUndefined()
    expect(await server.core.context.database.db().collection('articles').findOne({ _id: new ObjectId(id) })).not.toHaveProperty('_draft')
  })

  it('refuses an invalid working copy on publish, discards and unpublishes', async () => {
    const ed = await server.as('ed')
    const editor = ed.collection<Article>('articles')
    const { insertedIds } = await editor.insert({ title: 'Stable' } as never)
    const id = insertedIds![0]!
    await editor.publish(id)
    // bypass the API: a working copy the schema refuses
    await server.core.context.database.db().collection('articles').updateOne({ _id: new ObjectId(id) }, { $set: { '_draft.title': '' } })
    await expect(editor.publish(id)).rejects.toMatchObject({ status: 400 })
    await editor.discardDraft(id)
    expect(await editor.findById(id, { drafts: true })).toMatchObject({ title: 'Stable' })
    await expect(editor.discardDraft(id)).rejects.toMatchObject({ status: 400 })

    await editor.update((await editor.findById(id))!, { body: 'pending' } as never)
    await editor.unpublish(id)
    const rita = await server.as('rita')
    expect(await rita.collection('articles').findById(id)).toBeNull()
    expect(await editor.findById(id, { drafts: true })).toMatchObject({ title: 'Stable', body: 'pending', _status: 'draft' })
    // a draft is edited in place
    await editor.update((await editor.findById(id, { drafts: true }))!, { body: 'direct' } as never)
    expect(await server.core.context.database.db().collection('articles').findOne({ _id: new ObjectId(id) })).toMatchObject({ body: 'direct' })
  })

  it('records publish in the audit and works with soft delete', async () => {
    const ed = await server.as('ed')
    const editor = ed.collection<Article>('articles')
    const { insertedIds } = await editor.insert({ title: 'Audited' } as never)
    const id = insertedIds![0]!
    await editor.publish(id)
    await new Promise(resolve => setTimeout(resolve, 100))
    const history = await server.core.collection('articles', { user: 'system' }).history(id) as Array<{ operation: string }>
    expect(history.map(record => record.operation)).toEqual(['publish', 'insert'])
    await editor.remove(id)
    const rita = await server.as('rita')
    expect(await rita.collection('articles').findById(id)).toBeNull()
    await editor.restore(id)
    expect(await rita.collection('articles').findById(id)).toMatchObject({ title: 'Audited' })
    // an update of many published documents is refused
    expect((await ed.fetch('/mongodb/collections/articles/documents/many/update?matchAll=true', { method: 'PATCH', body: JSON.stringify({ $set: { body: 'x' } }) })).status).toBe(400)
  })
})
