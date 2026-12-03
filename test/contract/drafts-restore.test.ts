import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import type { StaticServer } from './setup/static-server'
import { startStaticServer } from './setup/static-server'
import { isInProcess } from './setup/target'

// 2.11.0 (plan 11 phases 5 and 6): restore from the audit history and the drafts behaviour over HTTP

const pages = defineMongocampCollection({
  name: 'pages',
  schema: z.object({ title: z.string().min(1), body: z.string().optional() }),
  validation: 'error',
  drafts: true,
  audit: true,
  versioned: true,
  timestamps: true,
})
const notes = defineMongocampCollection({ name: 'notes', schema: z.object({ text: z.string() }), audit: true, owner: true })

describe.runIf(isInProcess())('drafts and restore', () => {
  let server: StaticServer
  const base = '/mongodb/collections'

  beforeAll(async () => {
    server = await startStaticServer('drafts')
    await server.core.use(collections([pages, notes]))
  })
  afterAll(async () => {
    await server?.close()
  })

  const json = async (response: Response) => response.json() as Promise<Record<string, unknown>>
  const history = async (collection: string, id: string): Promise<Array<{ _id: { $oid: string }, operation: string, after?: Record<string, unknown> }>> => {
    await new Promise(resolve => setTimeout(resolve, 150))
    return (await server.call(await server.token('admin'), 'GET', `${base}/${collection}/documents/${id}/history?extendedJson=canonical`)).json() as never
  }

  it('publishes, keeps edits in the working copy, discards and unpublishes', async () => {
    const ann = await server.token('ann')
    const bob = await server.token('bob')
    const id = (await json(await server.call(ann, 'PUT', `${base}/pages/documents`, { title: 'Home' }))).insertedIds as string[]
    const page = `${base}/pages/documents/${id[0]}`
    expect((await server.call(bob, 'GET', page)).status).toBe(404)
    expect(((await (await server.call(ann, 'GET', `${base}/pages/documents?drafts=true`)).json()) as unknown[]).length).toBe(1)
    expect((await server.call(ann, 'GET', `${base}/pages/documents?drafts=maybe`)).status).toBe(400)
    expect((await server.call(ann, 'POST', `${page}/publish`)).status).toBe(200)
    expect(await json(await server.call(bob, 'GET', page))).toMatchObject({ title: 'Home', _status: 'published', publishedBy: 'ann' })

    const current = await json(await server.call(ann, 'GET', `${page}?drafts=true`))
    expect((await server.call(ann, 'PATCH', `${page}/partial`, { body: 'draft text', _v: current._v })).status).toBe(200)
    const read = await json(await server.call(bob, 'GET', page))
    expect(read.body).toBeUndefined()
    expect(read._draft).toBeUndefined()
    expect(await json(await server.call(ann, 'GET', `${page}?drafts=true`))).toMatchObject({ title: 'Home', body: 'draft text' })
    expect((await json(await server.call(ann, 'POST', `${base}/pages/documents/count?drafts=true`, {}))).count).toBe(1)

    expect((await server.call(ann, 'POST', `${page}/discard-draft`)).status).toBe(200)
    expect((await server.call(ann, 'POST', `${page}/discard-draft`)).status).toBe(400)
    expect((await json(await server.call(ann, 'GET', `${page}?drafts=true`))).body).toBeUndefined()

    expect((await server.call(ann, 'POST', `${page}/unpublish`)).status).toBe(200)
    expect((await server.call(bob, 'GET', page)).status).toBe(404)
    expect((await history('pages', id[0]!)).map(record => record.operation)).toEqual(['unpublish', 'discardDraft', 'update', 'publish', 'insert'])
    // a collection without drafts
    expect((await server.call(ann, 'POST', `${base}/notes/documents/${id[0]}/publish`)).status).toBe(400)
    const declaration = await json(await server.call(ann, 'GET', `${base}/pages/declaration`))
    expect(declaration.drafts).toEqual({ readers: { kind: 'all' } })
    expect(declaration.systemFields).toEqual(expect.arrayContaining(['_status', '_draft', 'publishedAt']))
  })

  it('restores a version of a document from its history, also a deleted one', async () => {
    const ann = await server.token('ann')
    const id = ((await json(await server.call(ann, 'PUT', `${base}/notes/documents`, { text: 'one' }))).insertedIds as string[])[0]!
    const note = `${base}/notes/documents/${id}`
    await server.call(ann, 'PATCH', `${note}/partial`, { text: 'two' })
    await server.call(ann, 'PATCH', `${note}/partial`, { text: 'three' })
    const records = await history('notes', id)
    const first = records.find(record => record.operation === 'insert')!
    expect((await server.call(ann, 'POST', `${note}/history/${first._id.$oid}/restore`)).status).toBe(200)
    expect((await json(await server.call(ann, 'GET', note))).text).toBe('one')
    expect((await server.call(ann, 'POST', `${note}/history/${first._id.$oid}/restore?state=before`)).status).toBe(400)
    expect((await server.call(ann, 'POST', `${note}/history/${first._id.$oid}/restore?state=never`)).status).toBe(400)
    expect((await server.call(ann, 'POST', `${note}/history/0123456789abcdef01234567/restore`)).status).toBe(404)
    // bob does not own the note
    expect((await server.call(await server.token('bob'), 'POST', `${note}/history/${first._id.$oid}/restore`)).status).toBe(404)
    await server.call(ann, 'DELETE', note)
    const deleted = (await history('notes', id)).find(record => record.operation === 'delete')!
    expect((await server.call(ann, 'POST', `${note}/history/${deleted._id.$oid}/restore?state=before`)).status).toBe(200)
    expect((await json(await server.call(ann, 'GET', note))).text).toBe('one')
    expect((await history('notes', id))[0]).toMatchObject({ operation: 'restore' })
    // no audit
    expect((await server.call(ann, 'POST', `${base}/plain/documents/${id}/history/${first._id.$oid}/restore`)).status).toBe(400)
  })
})
