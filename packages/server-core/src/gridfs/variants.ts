import { Readable } from 'node:stream'
import type { Document, ObjectId } from 'mongodb'
import { GridFSBucket } from 'mongodb'
import { lookup } from 'mime-types'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import type { DeclaredBucket, VariantFormat, VariantParams } from './declarations'
import { checkVariantParams } from './declarations'
import type { Bucket } from './files'
import { gridFsBucket } from './files'

/**
 * Image variants (2.11.0): `GET …/files/{id}/file?w=320&format=webp` answers a resized copy of an image of a declared bucket with
 * `variants`. Only the sizes, formats and presets of the declaration are allowed, so clients cannot fill the cache with arbitrary sizes.
 * A variant is rendered once by `sharp` (an optional dependency, loaded on first use: 501 without it) and stored in the GridFS bucket
 * `<bucket>.variants` (keyed by file id and parameters, deleted with the file); a small in-memory cache answers repeated requests.
 */

export const VariantsSuffix = '.variants'
export const DefaultVariantFormats: readonly VariantFormat[] = ['webp', 'jpeg', 'png']
export const DefaultVariantQuality = 80
const VariantParamNames = ['w', 'h', 'fit', 'format', 'quality', 'preset'] as const

/** How often a variant was rendered (not served from a cache), for tests and metrics. */
export const variantStats = { renders: 0 }

type SharpFactory = (input: Buffer, options?: { limitInputPixels?: number, failOn?: 'none' | 'truncated' | 'error' | 'warning' }) => {
  rotate: () => ReturnType<SharpFactory>
  resize: (options: { width?: number, height?: number, fit?: string, withoutEnlargement?: boolean }) => ReturnType<SharpFactory>
  toFormat: (format: string, options?: { quality?: number }) => ReturnType<SharpFactory>
  toBuffer: () => Promise<Buffer>
}

let sharpLoader: Promise<SharpFactory | undefined> | undefined

/** `sharp`, loaded once on first use; undefined when it is not installed. */
function loadSharp(): Promise<SharpFactory | undefined> {
  sharpLoader ??= import('sharp' as string).then(module => (module.default ?? module) as SharpFactory, () => undefined)
  return sharpLoader
}

/** The variant parameters of a query (`w`, `h`, `fit`, `format`, `quality`, `preset`); undefined when there are none. */
export function variantQuery(params: URLSearchParams): Record<string, string> | undefined {
  const entries = VariantParamNames.map(name => [name, params.get(name)] as const).filter((entry): entry is readonly [typeof VariantParamNames[number], string] => entry[1] !== null && entry[1] !== '')
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}

/**
 * The parameters of a requested variant, checked against the declaration: 400 for a bucket without `variants`, an unknown preset, or a
 * size or format that is not declared. `quality` comes from presets only.
 */
export function resolveVariant(declared: DeclaredBucket | undefined, bucketName: string, query: Record<string, string>): VariantParams {
  const variants = declared?.definition.variants
  if (variants === undefined) {
    throw MongocampError.badRequest(`image variants need a declared bucket with variants (bucket ${bucketName})`)
  }
  if (query.preset !== undefined) {
    const preset = variants.presets?.[query.preset]
    if (preset === undefined || Object.keys(query).length > 1) {
      throw MongocampError.badRequest(`the bucket ${bucketName} has no preset ${query.preset}${Object.keys(query).length > 1 ? ' (a preset takes no other parameters)' : ''}`)
    }
    return { ...preset }
  }
  if (query.quality !== undefined) {
    throw MongocampError.badRequest('quality is set by the presets of the bucket')
  }
  const number = (name: 'w' | 'h') => {
    const value = query[name]
    if (value === undefined) {
      return undefined
    }
    if (!/^\d+$/.test(value)) {
      throw MongocampError.decodeFailure(`query parameter ${name}`, 'a whole number')
    }
    return Number(value)
  }
  const params: VariantParams = {}
  const w = number('w')
  const h = number('h')
  if (w !== undefined) {
    if (!(variants.widths ?? []).includes(w)) {
      throw MongocampError.badRequest(`the width ${w} is not allowed in the bucket ${bucketName} (widths: ${(variants.widths ?? []).join(', ') || 'none'})`)
    }
    params.w = w
  }
  if (h !== undefined) {
    if (!(variants.heights ?? []).includes(h)) {
      throw MongocampError.badRequest(`the height ${h} is not allowed in the bucket ${bucketName} (heights: ${(variants.heights ?? []).join(', ') || 'none'})`)
    }
    params.h = h
  }
  if (query.format !== undefined) {
    const formats = variants.formats ?? DefaultVariantFormats
    if (!formats.includes(query.format as VariantFormat)) {
      throw MongocampError.badRequest(`the format ${query.format} is not allowed in the bucket ${bucketName} (formats: ${formats.join(', ')})`)
    }
    params.format = query.format as VariantFormat
  }
  if (query.fit !== undefined) {
    params.fit = query.fit as NonNullable<VariantParams['fit']>
  }
  try {
    return checkVariantParams(params, 'the variant')
  }
  catch (error) {
    throw MongocampError.badRequest(error instanceof Error ? error.message : String(error))
  }
}

/** The parameters as a canonical text (sorted), the key of the cache and the `v` of a signed link. */
export function variantKey(params: VariantParams): string {
  return Object.entries(params).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => `${key}=${String(value)}`).join('&')
}

/** The parameters of a canonical text (`variantKey`), as stored in a signed link. */
export function variantFromKey(key: string): VariantParams {
  const params: Record<string, string | number> = Object.fromEntries(new URLSearchParams(key))
  for (const name of ['w', 'h', 'quality']) {
    if (params[name] !== undefined) {
      params[name] = Number(params[name])
    }
  }
  try {
    return checkVariantParams(params as VariantParams, 'the variant of the link')
  }
  catch (error) {
    throw MongocampError.badRequest(error instanceof Error ? error.message : String(error))
  }
}

function variantsBucket(bucket: Bucket): GridFSBucket {
  return new GridFSBucket(bucket.db, { bucketName: `${bucket.name}${VariantsSuffix}` })
}

/** A small least-recently-used cache of rendered variants. */
class VariantCache {
  private readonly entries = new Map<string, { data: Buffer, type: string }>()
  private bytes = 0

  constructor(private readonly maxBytes = 32 * 1024 * 1024, private readonly maxEntryBytes = 4 * 1024 * 1024) {}

  get(key: string): { data: Buffer, type: string } | undefined {
    const entry = this.entries.get(key)
    if (entry !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, entry)
    }
    return entry
  }

  set(key: string, entry: { data: Buffer, type: string }): void {
    if (entry.data.length > this.maxEntryBytes) {
      return
    }
    this.delete(key)
    this.entries.set(key, entry)
    this.bytes += entry.data.length
    for (const [oldest, value] of this.entries) {
      if (this.bytes <= this.maxBytes) {
        break
      }
      this.entries.delete(oldest)
      this.bytes -= value.data.length
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key)
    if (entry !== undefined) {
      this.entries.delete(key)
      this.bytes -= entry.data.length
    }
  }

  deletePrefix(prefix: string): void {
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) {
        this.delete(key)
      }
    }
  }
}

const cache = new VariantCache()
const rendering = new Map<string, Promise<{ data: Buffer, type: string }>>()

/**
 * 3.0.0 (security review M5): a small compressed file can decode to gigabytes of pixels. Images above `MaxInputPixels` are refused (415),
 * at most `MaxParallelRenders` renders run at once (more answer 503 with `Retry-After`).
 */
export const MaxInputPixels = 40_000_000
export const MaxParallelRenders = 4
let activeRenders = 0

async function readAll(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as unknown as Uint8Array))
  }
  return Buffer.concat(chunks)
}

function cacheKey(bucket: Bucket, fileId: ObjectId, params: VariantParams): string {
  return `${bucket.db.databaseName}:${bucket.name}:${fileId.toHexString()}:${variantKey(params)}`
}

async function render(bucket: Bucket, document: Document, params: VariantParams): Promise<{ data: Buffer, type: string }> {
  const fileId = document._id as ObjectId
  const name = `${fileId.toHexString()}:${variantKey(params)}`
  const stored = await variantsBucket(bucket).find({ filename: name }).limit(1).next()
  if (stored !== null) {
    return { data: await readAll(variantsBucket(bucket).openDownloadStream(stored._id)), type: String(stored.metadata?.contentType ?? 'application/octet-stream') }
  }
  const sharp = await loadSharp()
  if (sharp === undefined) {
    throw new MongocampError('image variants need the optional dependency sharp (npm install sharp)', 501, ErrorCodes.dependencyMissing)
  }
  if (activeRenders >= MaxParallelRenders) {
    const busy = new MongocampError('the image variants are busy, try again', 503, ErrorCodes.renderBusy)
    busy.headers = { 'retry-after': '1' }
    throw busy
  }
  activeRenders += 1
  try {
    return await renderNew(sharp, bucket, document, params, name)
  }
  finally {
    activeRenders -= 1
  }
}

async function renderNew(sharp: NonNullable<Awaited<ReturnType<typeof loadSharp>>>, bucket: Bucket, document: Document, params: VariantParams, name: string): Promise<{ data: Buffer, type: string }> {
  const fileId = document._id as ObjectId
  const source = await readAll(gridFsBucket(bucket).openDownloadStream(fileId))
  const format = params.format ?? 'webp'
  let data: Buffer
  try {
    let image = sharp(source, { limitInputPixels: MaxInputPixels, failOn: 'error' }).rotate()
    if (params.w !== undefined || params.h !== undefined) {
      image = image.resize({ ...(params.w !== undefined ? { width: params.w } : {}), ...(params.h !== undefined ? { height: params.h } : {}), fit: params.fit ?? 'cover', withoutEnlargement: true })
    }
    data = await image.toFormat(format, { quality: params.quality ?? DefaultVariantQuality }).toBuffer()
  }
  catch (error) {
    throw new MongocampError(`the file ${String(document.filename)} cannot be read as an image: ${error instanceof Error ? error.message : String(error)}`, 415, ErrorCodes.noImage)
  }
  variantStats.renders += 1
  const type = `image/${format}`
  const upload = variantsBucket(bucket).openUploadStream(name, { metadata: { source: fileId, params: variantKey(params), contentType: type } })
  await new Promise<void>((resolve, reject) => {
    upload.once('finish', () => resolve())
    upload.once('error', reject)
    upload.end(data)
  })
  return { data, type }
}

/** The answer of a variant of a file (rendered or from a cache); 415 when the file is no image. */
export async function variantResponse(bucket: Bucket, document: Document, params: VariantParams, cacheAge: string): Promise<Response> {
  const filename = String(document.filename ?? '')
  const type = lookup(filename)
  if (type !== false && !type.startsWith('image/')) {
    throw new MongocampError(`the file ${filename} is no image`, 415, ErrorCodes.noImage)
  }
  const key = cacheKey(bucket, document._id as ObjectId, params)
  let entry = cache.get(key)
  if (entry === undefined) {
    let pending = rendering.get(key)
    if (pending === undefined) {
      pending = render(bucket, document, params).finally(() => rendering.delete(key))
      rendering.set(key, pending)
    }
    entry = await pending
    cache.set(key, entry)
  }
  return new Response(Readable.toWeb(Readable.from([entry.data])) as ReadableStream, {
    headers: { 'content-type': entry.type, 'content-length': String(entry.data.length), 'content-disposition': 'inline', 'cache-control': `max-age=${cacheAge}` },
  })
}

/** Deletes the stored variants of a file (with the file). */
export async function deleteVariants(bucket: Bucket, fileId: ObjectId): Promise<void> {
  cache.deletePrefix(`${bucket.db.databaseName}:${bucket.name}:${fileId.toHexString()}:`)
  const variants = variantsBucket(bucket)
  for (const file of await variants.find({ 'metadata.source': fileId }).toArray()) {
    await variants.delete(file._id).catch(() => undefined)
  }
}

/** Drops the stored variants of a bucket (with the bucket, or when it is cleared). */
export async function dropVariants(bucket: Bucket): Promise<void> {
  cache.deletePrefix(`${bucket.db.databaseName}:${bucket.name}:`)
  await variantsBucket(bucket).drop().catch(() => undefined)
}
