import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { buckets, collections, defineMongocampBucket, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import type { StaticServer } from './setup/static-server'
import { startStaticServer } from './setup/static-server'
import { isInProcess, request } from './setup/target'

// 2.11.0 (plan 11 phases 7–10): declared buckets, signed links, image variants and file references over HTTP

const photos = defineMongocampBucket({
  name: 'photos',
  maxBytes: 100_000,
  mimeTypes: ['image/*'],
  metadata: z.object({ caption: z.string().max(40).optional() }),
  owner: { field: 'by' },
  access: { delete: ({ user }) => ({ 'metadata.by': user.userId }) },
  variants: { widths: [16], heights: [16], formats: ['png', 'webp'], presets: { tiny: { w: 8, format: 'png' } } },
  expandLinkSeconds: 60,
})
const albums = defineMongocampCollection({
  name: 'albums',
  schema: z.object({ title: z.string(), coverId: z.instanceof(ObjectId).optional(), photoIds: z.array(z.instanceof(ObjectId)).optional() }),
  refs: { coverId: { bucket: 'photos', onDelete: 'delete-file' }, photoIds: { bucket: 'photos' } },
  validateRefs: true,
})

let png: Buffer

async function upload(server: StaticServer, token: string, bucket: string, content: Uint8Array, fileName: string, metadata?: unknown): Promise<Response> {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(content)]), fileName)
  if (metadata !== undefined) {
    form.append('metaData', JSON.stringify(metadata))
  }
  return server.call(token, 'PUT', `/mongodb/buckets/${bucket}/files`, form)
}

describe.runIf(isInProcess())('declared buckets, links, variants, file references', () => {
  let server: StaticServer
  const files = '/mongodb/buckets/photos/files'

  beforeAll(async () => {
    const { default: sharp } = await import('sharp')
    png = await sharp({ create: { width: 40, height: 30, channels: 4, background: '#08f' } }).png().toBuffer()
    server = await startStaticServer('files')
    await server.core.use(buckets([photos]))
    await server.core.use(collections([albums]))
  })
  afterAll(async () => {
    await server?.close()
  })

  const idOf = async (response: Response) => ((await response.json()) as { insertedIds: string[] }).insertedIds[0]!

  it('checks size, content and metadata of uploads and keeps files to their owner', async () => {
    const ann = await server.token('ann')
    const bob = await server.token('bob')
    expect((await upload(server, ann, 'photos', new Uint8Array(120_000), 'big.png')).status).toBe(413)
    expect((await upload(server, ann, 'photos', new TextEncoder().encode('%PDF-1.7\n'), 'doc.png')).status).toBe(415)
    expect((await upload(server, ann, 'photos', png, 'p.png', { caption: 'x'.repeat(50) })).status).toBe(400)
    const id = await idOf(await upload(server, ann, 'photos', png, 'p.png', { caption: 'Sea', by: 'bob' }))
    const info = await (await server.call(ann, 'GET', `${files}/${id}`)).json() as { metadata: Record<string, unknown> }
    expect(info.metadata).toEqual({ caption: 'Sea', by: 'ann' })
    expect((await server.call(bob, 'GET', `${files}/${id}`)).status).toBe(404)
    expect(await (await server.call(bob, 'POST', `${files}/search`, { filter: '' })).json()).toEqual([])
    expect(((await (await server.call(ann, 'POST', files, { filter: {} })).json()) as unknown[]).length).toBe(1)
    expect((await server.call(ann, 'PATCH', `${files}/${id}`, { metadata: { caption: 'y'.repeat(50) } })).status).toBe(400)
    expect((await server.call(ann, 'PATCH', `${files}/${id}`, { filename: 'sea.png', metadata: { caption: 'Blue' } })).status).toBe(200)
    expect((await server.call(bob, 'DELETE', `${files}/${id}`)).status).toBe(404)
    const bucket = await (await server.call(ann, 'GET', '/mongodb/buckets/photos')).json() as { declared: boolean, referencedBy: unknown[] }
    expect(bucket).toMatchObject({ declared: true, referencedBy: [{ collection: 'albums', field: 'coverId', many: false }, { collection: 'albums', field: 'photoIds', many: true }] })
  })

  it('answers signed links, refuses changed or expired ones and revokes them', async () => {
    const ann = await server.token('ann')
    const id = await idOf(await upload(server, ann, 'photos', png, 'link.png'))
    const link = await (await server.call(ann, 'POST', `${files}/${id}/link`, { expiresIn: '5m', variant: { w: 16, format: 'webp' } })).json() as { url: string, token: string, expiresAt: string }
    const signed = await request(link.url, {}, server.baseUrl)
    expect(signed.status).toBe(200)
    expect(signed.headers.get('content-type')).toBe('image/webp')
    expect(signed.headers.get('referrer-policy')).toBe('no-referrer')
    expect((await request(`${link.url.slice(0, -2)}xx`, {}, server.baseUrl)).status).toBe(403)
    expect((await server.call(ann, 'POST', `${files}/${id}/link`, { expiresIn: 'soon' })).status).toBe(400)
    expect((await server.call(ann, 'POST', `${files}/${id}/link`, { expiresIn: '-5' })).status).toBe(400)
    expect((await server.call(ann, 'POST', `${files}/${id}/link`, { variant: 'big' })).status).toBe(400)
    const short = await (await server.call(ann, 'POST', `${files}/${id}/link`, { expiresIn: 1 })).json() as { url: string }
    await new Promise(resolve => setTimeout(resolve, 2100))
    expect((await request(short.url, {}, server.baseUrl)).status).toBe(410)
    // 3.0.0 (security review M1): the links of all users of an owner bucket are revoked by an administrator only
    expect((await server.call(ann, 'DELETE', '/mongodb/buckets/photos/links')).status).toBe(403)
    expect((await server.call(await server.token('admin'), 'DELETE', '/mongodb/buckets/photos/links')).status).toBe(200)
    expect((await request(link.url, {}, server.baseUrl)).status).toBe(403)
  })

  it('renders declared variants and deletes them with the file', async () => {
    const ann = await server.token('ann')
    const id = await idOf(await upload(server, ann, 'photos', png, 'v.png'))
    const variant = await server.call(ann, 'GET', `${files}/${id}/file?w=16&h=16&fit=contain&format=png`)
    expect(variant.status).toBe(200)
    expect(variant.headers.get('content-type')).toBe('image/png')
    expect((await server.call(ann, 'GET', `${files}/${id}/file?preset=tiny`)).status).toBe(200)
    expect((await server.call(ann, 'GET', `${files}/${id}/file?preset=huge`)).status).toBe(400)
    expect((await server.call(ann, 'GET', `${files}/${id}/file?preset=tiny&w=16`)).status).toBe(400)
    expect((await server.call(ann, 'GET', `${files}/${id}/file?w=abc`)).status).toBe(400)
    expect((await server.call(ann, 'GET', `${files}/${id}/file?h=99`)).status).toBe(400)
    expect((await server.call(ann, 'GET', `${files}/${id}/file?fit=round`)).status).toBe(400)
    // undeclared bucket: no variants
    const other = await idOf(await upload(server, ann, 'misc', png, 'm.png'))
    expect((await server.call(ann, 'GET', `/mongodb/buckets/misc/files/${other}/file?w=16`)).status).toBe(400)
    const db = server.core.context.database.db()
    expect(await db.collection('photos.variants.files').countDocuments({ 'metadata.source': new ObjectId(id) })).toBe(2)
    expect((await server.call(ann, 'DELETE', `${files}/${id}`)).status).toBe(200)
    expect(await db.collection('photos.variants.files').countDocuments({ 'metadata.source': new ObjectId(id) })).toBe(0)
    expect((await server.call(ann, 'DELETE', '/mongodb/buckets/misc/clear')).status).toBe(200)
  })

  it('checks, expands and cleans up file references', async () => {
    const ann = await server.token('ann')
    const bob = await server.token('bob')
    const cover = await idOf(await upload(server, ann, 'photos', png, 'cover.png'))
    const extra = await idOf(await upload(server, ann, 'photos', png, 'extra.png'))
    const albumsPath = '/mongodb/collections/albums/documents'
    expect((await server.call(ann, 'PUT', albumsPath, { title: 'Bad', coverId: { $oid: new ObjectId().toHexString() } })).status).toBe(400)
    const album = await idOf(await server.call(ann, 'PUT', albumsPath, { title: 'Trip', coverId: { $oid: cover }, photoIds: [{ $oid: extra }] }))
    expect((await server.call(ann, 'PATCH', `${albumsPath}/${album}/partial`, { coverId: { $oid: new ObjectId().toHexString() } })).status).toBe(400)
    const expanded = await (await server.call(ann, 'GET', `${albumsPath}/${album}?expand=coverId&expand=photoIds`)).json() as { coverId: { _id: string, filename: string, link: string }, photoIds: Array<{ filename: string }> }
    expect(expanded.coverId).toMatchObject({ _id: cover, filename: 'cover.png' })
    expect((await request(expanded.coverId.link, {}, server.baseUrl)).status).toBe(200)
    expect(expanded.photoIds.map(photo => photo.filename)).toEqual(['extra.png'])
    expect((await server.call(ann, 'GET', `${albumsPath}/${album}?expand=coverId.size`)).status).toBe(400)
    // bob reads the album, not ann's files
    expect(await (await server.call(bob, 'GET', `${albumsPath}/${album}?expand=coverId`)).json()).toMatchObject({ coverId: null })
    expect((await server.call(ann, 'DELETE', `${albumsPath}/${album}`)).status).toBe(200)
    await expect.poll(async () => (await server.call(ann, 'GET', `${files}/${cover}`)).status).toBe(404)
    expect((await server.call(ann, 'GET', `${files}/${extra}`)).status).toBe(200)
  })
})
