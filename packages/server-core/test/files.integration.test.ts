import { MongoClient, ObjectId } from 'mongodb'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { ExpandedFile, InferBucketMetadata, ServerExpanded } from '../src'
import { buckets, defineMongocampBucket, defineMongocampCollection, variantStats } from '../src'
import { acceptedMimeType, sniffMimeType } from '../src/gridfs/sniff'
import type { TestClient, TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 2.11.0 (plan 11 phases 7–10): declared buckets, signed links, image variants, file references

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

const avatars = defineMongocampBucket({
  name: 'avatars',
  maxBytes: 200_000,
  mimeTypes: ['image/png', 'image/jpeg'],
  metadata: z.object({ alt: z.string().max(20).optional() }),
  owner: true,
  variants: { widths: [32, 64], formats: ['webp', 'png'], presets: { thumb: { w: 16, h: 16, format: 'webp', quality: 50 } } },
  expandLinkSeconds: 600,
})
const documentsBucket = defineMongocampBucket({ name: 'docs', mimeTypes: ['application/pdf', 'text/csv'] })
const people = defineMongocampCollection({
  name: 'people',
  schema: z.object({ name: z.string(), avatarId: z.instanceof(ObjectId).optional() }),
  refs: { avatarId: { bucket: 'avatars', onDelete: 'delete-file' } },
  validateRefs: true,
})

const roles = [{ name: 'user', isAdmin: false, collectionGrants: [
  { name: '*', read: true, write: true, administrate: false, grantType: 'COLLECTION' as const },
  { name: '*', read: true, write: true, administrate: false, grantType: 'BUCKET' as const },
] }]

let png: Buffer

async function upload(client: TestClient, bucket: string, content: Uint8Array, fileName: string, metadata?: unknown): Promise<Response> {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(content)]), fileName)
  if (metadata !== undefined) {
    form.append('metaData', JSON.stringify(metadata))
  }
  return client.fetch(`/mongodb/buckets/${bucket}/files`, { method: 'PUT', body: form })
}

describe('content types', () => {
  it('sniffs the type from the content, not the name', async () => {
    const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer()
    expect(sniffMimeType(image)).toBe('image/png')
    expect(sniffMimeType(new TextEncoder().encode('MZ\x90\x00binary'))).toBe('application/x-msdownload')
    expect(sniffMimeType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('image/svg+xml')
    expect(acceptedMimeType(new TextEncoder().encode('a,b\n1,2\n'), 'text/csv', ['text/csv'])).toBe('text/csv')
    expect(acceptedMimeType(new TextEncoder().encode('MZ\x90\x00'), 'image/png', ['image/*'])).toBeUndefined()
  })

  it('types the metadata and the expanded file references', () => {
    expectTypeOf<InferBucketMetadata<typeof avatars>>().toEqualTypeOf<{ alt?: string | undefined }>()
    type Person = { name: string, avatarId?: ObjectId }
    expectTypeOf<ServerExpanded<Person, { avatarId: '#file' }, 'avatarId', Record<never, never>>['avatarId']>().toEqualTypeOf<ExpandedFile | null | undefined>()
  })
})

describe.runIf(await reachable())('declared buckets', () => {
  let server: TestServer
  let ann: TestClient
  let bob: TestClient

  beforeAll(async () => {
    png = await sharp({ create: { width: 100, height: 80, channels: 3, background: '#3a7' } }).png().toBuffer()
    server = await createMongocampTestServer({ roles, users: [{ id: 'ann', roles: ['user'] }, { id: 'bob', roles: ['user'] }] })
    await server.core.use(buckets([avatars, documentsBucket]))
    ann = await server.as('ann')
    bob = await server.as('bob')
  })
  afterAll(async () => {
    await server?.close()
  })

  it('refuses oversized files (413), wrong content (415) and invalid metadata (400), and stores nothing then', async () => {
    expect((await upload(ann, 'avatars', new Uint8Array(250_000).fill(1), 'big.png')).status).toBe(413)
    const exe = new Uint8Array([0x4D, 0x5A, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00])
    const renamed = await upload(ann, 'avatars', exe, 'cat.png')
    expect(renamed.status).toBe(415)
    expect(renamed.headers.get('x-error-code')).toBe('4151')
    const invalid = await upload(ann, 'avatars', png, 'me.png', { alt: 'x'.repeat(30) })
    expect(invalid.status).toBe(400)
    expect(await server.core.context.database.db().collection('avatars.files').countDocuments()).toBe(0)
    expect((await upload(ann, 'docs', new TextEncoder().encode('a,b\n1,2\n'), 'list.csv')).status).toBe(200)
  })

  it('keeps the files of their owner and leaves undeclared buckets as they are', async () => {
    const response = await upload(ann, 'avatars', png, 'ann.png', { alt: 'Ann', owner: 'bob' })
    expect(response.status).toBe(200)
    const id = (await response.json() as { insertedIds: string[] }).insertedIds[0]!
    const info = await (await ann.fetch(`/mongodb/buckets/avatars/files/${id}`)).json() as { metadata: Record<string, unknown> }
    expect(info.metadata).toEqual({ alt: 'Ann', owner: 'ann' })
    expect((await bob.fetch(`/mongodb/buckets/avatars/files/${id}`)).status).toBe(404)
    expect((await bob.fetch(`/mongodb/buckets/avatars/files/${id}/file`)).status).toBe(404)
    expect(await (await bob.fetch('/mongodb/buckets/avatars/files')).json()).toEqual([])
    expect((await bob.fetch(`/mongodb/buckets/avatars/files/${id}`, { method: 'DELETE' })).status).toBe(404)
    expect((await (await ann.fetch('/mongodb/buckets/avatars/files')).json() as unknown[]).length).toBe(1)
    // a change keeps the owner
    await ann.fetch(`/mongodb/buckets/avatars/files/${id}`, { method: 'PATCH', body: JSON.stringify({ metadata: { alt: 'Ann B', owner: 'bob' } }) })
    expect((await (await ann.fetch(`/mongodb/buckets/avatars/files/${id}`)).json() as { metadata: unknown }).metadata).toEqual({ alt: 'Ann B', owner: 'ann' })
    // undeclared: anything goes
    expect((await upload(bob, 'misc', new Uint8Array([0x4D, 0x5A]), 'tool.png', { owner: 'x' })).status).toBe(200)
    const bucket = await (await bob.fetch('/mongodb/buckets/avatars')).json() as { declared: boolean }
    expect(bucket.declared).toBe(true)
  })

  it('answers signed links that expire, refuses changed ones and revokes them with a new salt', async () => {
    const id = (await (await upload(ann, 'avatars', png, 'link.png')).json() as { insertedIds: string[] }).insertedIds[0]!
    expect((await bob.fetch(`/mongodb/buckets/avatars/files/${id}/link`, { method: 'POST' })).status).toBe(404)
    const link = await (await ann.fetch(`/mongodb/buckets/avatars/files/${id}/link`, { method: 'POST', body: JSON.stringify({ expiresIn: '10m' }) })).json() as { url: string, token: string, expiresAt: string }
    expect(link.url).toBe(`/files/signed/${link.token}`)
    const download = await server.core.fetch(new Request(`http://test${link.url}`))
    expect(download.status).toBe(200)
    expect(download.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await download.arrayBuffer()).equals(png)).toBe(true)
    expect(download.headers.get('content-security-policy')).toContain('sandbox')
    expect(download.headers.get('cache-control')).toBe('private, max-age=0')
    // a changed payload (another file id) keeps the old signature
    const [payload, signature] = link.token.split('.')
    const changed = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), id: new ObjectId().toHexString() })).toString('base64url')
    expect((await server.core.fetch(new Request(`http://test/files/signed/${changed}.${signature}`))).status).toBe(403)
    expect((await server.core.fetch(new Request('http://test/files/signed/garbage'))).status).toBe(403)
    // longer than FILE_LINK_MAX_DURATION
    expect((await ann.fetch(`/mongodb/buckets/avatars/files/${id}/link`, { method: 'POST', body: JSON.stringify({ expiresIn: '30d' }) })).status).toBe(400)
    const short = await (await ann.fetch(`/mongodb/buckets/avatars/files/${id}/link`, { method: 'POST', body: JSON.stringify({ expiresIn: 1 }) })).json() as { url: string }
    await new Promise(resolve => setTimeout(resolve, 2100))
    expect((await server.core.fetch(new Request(`http://test${short.url}`))).status).toBe(410)
    // 3.0.0 (security review M1): revoking every link of an owner bucket reaches the links of all users: administrate only
    expect((await ann.fetch('/mongodb/buckets/avatars/links', { method: 'DELETE' })).status).toBe(403)
    expect((await server.admin.fetch('/mongodb/buckets/avatars/links', { method: 'DELETE' })).status).toBe(200)
    expect((await server.core.fetch(new Request(`http://test${link.url}`))).status).toBe(403)
  })

  it('renders allowed variants once, refuses others, and deletes them with the file', async () => {
    const id = (await (await upload(ann, 'avatars', png, 'variant.png')).json() as { insertedIds: string[] }).insertedIds[0]!
    const before = variantStats.renders
    const first = await ann.fetch(`/mongodb/buckets/avatars/files/${id}/file?w=32&format=webp`)
    expect(first.status).toBe(200)
    expect(first.headers.get('content-type')).toBe('image/webp')
    const metadata = await sharp(Buffer.from(await first.arrayBuffer())).metadata()
    expect([metadata.format, metadata.width]).toEqual(['webp', 32])
    const second = await ann.fetch(`/mongodb/buckets/avatars/files/${id}/file?format=webp&w=32`)
    expect(second.status).toBe(200)
    expect(variantStats.renders).toBe(before + 1)
    const thumb = await ann.fetch(`/mongodb/buckets/avatars/files/${id}/file?preset=thumb`)
    expect((await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).width).toBe(16)
    expect((await ann.fetch(`/mongodb/buckets/avatars/files/${id}/file?w=500`)).status).toBe(400)
    expect((await ann.fetch(`/mongodb/buckets/avatars/files/${id}/file?w=32&format=avif`)).status).toBe(400)
    expect((await ann.fetch(`/mongodb/buckets/avatars/files/${id}/file?w=32&quality=100`)).status).toBe(400)
    // a variant in a signed link
    const link = await (await ann.fetch(`/mongodb/buckets/avatars/files/${id}/link`, { method: 'POST', body: JSON.stringify({ variant: { preset: 'thumb' } }) })).json() as { url: string }
    const signed = await server.core.fetch(new Request(`http://test${link.url}`))
    expect(signed.headers.get('content-type')).toBe('image/webp')
    const db = server.core.context.database.db()
    expect(await db.collection('avatars.variants.files').countDocuments({ 'metadata.source': new ObjectId(id) })).toBe(2)
    // the variants are no bucket of their own
    expect(await (await server.admin.fetch('/mongodb/buckets')).json()).not.toContain('avatars.variants')
    expect((await ann.fetch(`/mongodb/buckets/avatars/files/${id}`, { method: 'DELETE' })).status).toBe(200)
    expect(await db.collection('avatars.variants.files').countDocuments({ 'metadata.source': new ObjectId(id) })).toBe(0)
    // no image
    const pdf = (await (await upload(ann, 'docs', new TextEncoder().encode('%PDF-1.4\n'), 'a.pdf')).json() as { insertedIds: string[] }).insertedIds[0]!
    expect((await ann.fetch(`/mongodb/buckets/docs/files/${pdf}/file?w=32`)).status).toBe(400)
  })
})

describe.runIf(await reachable())('file references', () => {
  let server: TestServer
  let ann: TestClient
  let bob: TestClient

  beforeAll(async () => {
    png ??= await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).png().toBuffer()
    server = await createMongocampTestServer({ roles, users: [{ id: 'ann', roles: ['user'] }, { id: 'bob', roles: ['user'] }] })
    await server.core.use(buckets([avatars]))
    const { collections } = await import('../src')
    await server.core.use(collections([people]))
    ann = await server.as('ann')
    bob = await server.as('bob')
  })
  afterAll(async () => {
    await server?.close()
  })

  it('checks on write, expands with a signed link and the read rules of the bucket, deletes the file with the document', async () => {
    const id = (await (await upload(ann, 'avatars', png, 'ann.png')).json() as { insertedIds: string[] }).insertedIds[0]!
    await expect(ann.collection('people').insert({ name: 'Nobody', avatarId: new ObjectId() })).rejects.toMatchObject({ status: 400 })
    const { insertedIds } = await ann.collection('people').insert({ name: 'Ann', avatarId: new ObjectId(id) })
    const expanded = await ann.collection('people').findById(insertedIds![0]!, { expand: ['avatarId'] }) as { avatarId: ExpandedFile }
    expect(expanded.avatarId).toMatchObject({ _id: id, filename: 'ann.png', metadata: { owner: 'ann' } })
    expect(expanded.avatarId.link).toMatch(/^\/files\/signed\//)
    expect((await server.core.fetch(new Request(`http://test${expanded.avatarId.link}`))).status).toBe(200)
    // bob may read the person, not ann's file
    expect(await bob.collection('people').findById(insertedIds![0]!, { expand: ['avatarId'] })).toMatchObject({ avatarId: null })
    const bucket = await (await ann.fetch('/mongodb/buckets/avatars')).json() as { referencedBy: unknown[] }
    expect(bucket.referencedBy).toEqual([{ collection: 'people', database: server.database, field: 'avatarId', many: false }])
    await ann.collection('people').remove(insertedIds![0]!)
    await expect.poll(() => server.core.context.database.db().collection('avatars.files').countDocuments({ _id: new ObjectId(id) })).toBe(0)
  })
})
