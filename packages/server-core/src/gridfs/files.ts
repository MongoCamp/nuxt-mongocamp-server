import { Readable } from 'node:stream'
import { ErrorCodes } from '../http/error-codes'
import { pipeline } from 'node:stream/promises'
import busboy from 'busboy'
import { lookup } from 'mime-types'
import type { Db, Document } from 'mongodb'
import { Double, GridFSBucket, Int32, Long, ObjectId } from 'mongodb'
import type { Schemas } from '../api-types'
import { BucketCollectionSuffix } from '../auth/model'
import { decodeAny, parseJson } from '../bson/json'
import { convertFields, isPlainObject } from '../bson/request'
import { idToString, legacyDocument, legacyValue } from '../bson/response'
import { BucketChunksSuffix, databaseOf, parseCollectionName } from '../collections/names'
import type { MongocampDatabase } from '../database'
import { readOptions, readPage } from '../documents/query'
import { MongocampError } from '../http/errors'
import type { CountMode, PaginationInfo, Paging } from '../http/paging'
import { contentDisposition } from '../http/content-disposition'

/**
 * GridFS buckets (`BucketRoutes.scala`, `BucketFileRoutes.scala`, `GridFsFileAdapter.scala`): a bucket `name` is the pair of collections
 * `name.files` and `name.chunks`, `database:name` is a bucket in another database.
 */

export interface Bucket {
  db: Db
  name: string
}

export function bucketOf(database: MongocampDatabase, bucket: string): Bucket {
  const name = parseCollectionName(bucket)
  return { db: databaseOf(database, name), name: name.name }
}

export function gridFsBucket(bucket: Bucket): GridFSBucket {
  return new GridFSBucket(bucket.db, { bucketName: bucket.name })
}

export const filesCollection = (bucket: Bucket) => bucket.db.collection(`${bucket.name}${BucketCollectionSuffix}`)
export const chunksCollection = (bucket: Bucket) => bucket.db.collection(`${bucket.name}${BucketChunksSuffix}`)

/** The buckets of the default database: the collections `*.files` without the suffix. */
export function bucketNames(collectionNames: string[]): string[] {
  return collectionNames.filter(name => name.endsWith(BucketCollectionSuffix)).map(name => name.slice(0, -BucketCollectionSuffix.length))
}

/** A number of a document: Int32, Int64 (files written by the Java driver) and Double are read with `promoteValues: false`. */
function numberOf(value: unknown): number {
  if (typeof value === 'number') {
    return value
  }
  if (value instanceof Long || value instanceof Int32 || value instanceof Double) {
    return Number(value.valueOf())
  }
  return Number(value ?? 0) || 0
}

/** count and size of a collection, zero for a collection that does not exist (`CollectionStatusService.statusOf`). */
async function sizeOf(db: Db, collection: string): Promise<{ count: number, size: number }> {
  try {
    const stats = await db.command({ collStats: collection })
    return { count: numberOf(stats.count), size: numberOf(stats.size) }
  }
  catch {
    return { count: 0, size: 0 }
  }
}

export async function bucketInformation(bucket: Bucket, name: string): Promise<Schemas['BucketInformation']> {
  const files = await sizeOf(bucket.db, `${bucket.name}${BucketCollectionSuffix}`)
  const chunks = await sizeOf(bucket.db, `${bucket.name}${BucketChunksSuffix}`)
  const size = files.size + chunks.size
  return { name, files: files.count, size, avgObjectSize: files.count > 0 ? size / files.count : 0 }
}

/** The document of `name.files` as `FileInformation`; a missing metadata is an empty map. */
export function fileInformation(document: Document): Schemas['FileInformation'] {
  const metadata = isPlainObject(document.metadata) ? legacyDocument(document.metadata) : {}
  return {
    _id: idToString(document._id),
    filename: String(document.filename ?? ''),
    length: numberOf(document.length),
    chunkSize: numberOf(document.chunkSize),
    uploadDate: String(legacyValue(document.uploadDate) ?? ''),
    metadata,
  }
}

/** A JSON map of a query parameter (filter, sort, projection of the GET route); like the Scala server a value that is no map is ignored. */
export function jsonMapParameter(value: string | null): Record<string, unknown> {
  if (value === null || value.trim() === '') {
    return {}
  }
  try {
    const parsed = decodeAny(parseJson(value))
    return isPlainObject(parsed) ? parsed : {}
  }
  catch {
    return {}
  }
}

export interface FileFindRequest {
  filter: Record<string, unknown>
  sort: Record<string, unknown>
  projection: Record<string, unknown>
}

export async function findFiles(bucket: Bucket, request: FileFindRequest, paging: Paging, count: CountMode = 'exact'): Promise<{ items: Schemas['FileInformation'][], info: PaginationInfo }> {
  const collection = filesCollection(bucket)
  const filter = convertFields(request.filter)
  const { documents, info } = await readPage(collection, { ...request, filter }, paging, count)
  return { items: documents.map(fileInformation), info }
}

/** The document of a file; the id of a file is always an ObjectId. */
export async function findFile(bucket: Bucket, id: ObjectId): Promise<Document> {
  const document = await filesCollection(bucket).findOne({ _id: id }, readOptions)
  if (!document) {
    throw MongocampError.notFound('could not find document')
  }
  return document
}

/** The metadata of the upload form: a JSON map, everything else is an empty map (`decode[Map[String, Any]](...).getOrElse(Map())`). */
export function uploadMetadata(text: string | undefined): Record<string, unknown> {
  return convertFields(jsonMapParameter(text ?? null))
}

/**
 * The upload of `FileUploadForm` (parts `file` and `metaData`), streamed into GridFS while the request is read. Clients send the file
 * before the metadata, so a metadata that comes after the file is written to the files document after the upload.
 */
export async function uploadFile(bucket: Bucket, request: Request, fileNameOverride: string | undefined, maxBytes = 0): Promise<ObjectId> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().startsWith('multipart/form-data') || !request.body) {
    throw MongocampError.decodeFailure('body', 'a multipart/form-data body with the part file is expected')
  }
  // 2.5.0: GRIDFS_UPLOAD_MAX_BYTES (0: no limit); busboy cuts the file at the limit, the partial file is deleted and the request is 413.
  // busboy reports `limit` when the file reaches `fileSize`: one byte more, so that a file of exactly the limit is accepted.
  const parser = busboy({ headers: { 'content-type': contentType }, ...(maxBytes > 0 ? { limits: { fileSize: maxBytes + 1 } } : {}) })
  let truncated = false
  const id = new ObjectId()
  let metadataText: string | undefined
  let uploaded: Promise<void> | undefined
  let metadataWithUpload = false

  parser.on('field', (name, value) => {
    if (name === 'metaData') {
      metadataText = value
    }
  })
  parser.on('file', (name, stream, info) => {
    if (name !== 'file' || uploaded) {
      stream.resume()
      return
    }
    const fileName = fileNameOverride || info.filename || 'file'
    metadataWithUpload = metadataText !== undefined
    stream.on('limit', () => {
      truncated = true
    })
    const target = gridFsBucket(bucket).openUploadStream(fileName, { id, metadata: uploadMetadata(metadataText) })
    uploaded = pipeline(stream, target)
    // a failed upload must not end as an unhandled rejection before the request is read completely
    uploaded.catch(() => undefined)
  })

  try {
    await pipeline(Readable.fromWeb(request.body as import('node:stream/web').ReadableStream), parser)
  }
  catch (error) {
    throw MongocampError.decodeFailure('body', error instanceof Error ? error.message : String(error))
  }
  if (!uploaded) {
    throw MongocampError.decodeFailure('body', 'the part file is missing')
  }
  await uploaded
  if (truncated) {
    await deleteFile(bucket, id)
    throw new MongocampError('the file is greater than GRIDFS_UPLOAD_MAX_BYTES', 413, ErrorCodes.uploadTooLarge)
  }
  if (!metadataWithUpload && metadataText !== undefined) {
    await filesCollection(bucket).updateOne({ _id: id }, { $set: { metadata: uploadMetadata(metadataText) } })
  }
  return id
}

/** The download with the headers of `FileResult`: images inline, every other file as attachment. */
export function downloadResponse(bucket: Bucket, document: Document, cacheAge: string): Response {
  const info = fileInformation(document)
  const contentType = lookup(info.filename) || 'application/octet-stream'
  const disposition = contentType.startsWith('image') ? 'inline' : 'attachment'
  const stream = gridFsBucket(bucket).openDownloadStream(document._id as ObjectId)
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      'content-type': contentType,
      'content-length': String(info.length),
      'content-disposition': contentDisposition(disposition, info.filename),
      'cache-control': `max-age=${cacheAge}`,
    },
  })
}

/** Deletes the document and the chunks of a file (`deleteById`). */
export async function deleteFile(bucket: Bucket, id: ObjectId): Promise<Schemas['DeleteResponse']> {
  const files = await filesCollection(bucket).deleteOne({ _id: id })
  const chunks = await chunksCollection(bucket).deleteMany({ files_id: id })
  // the Scala server answered false for a file with more or less than one chunk, here only the acknowledgement counts
  return { wasAcknowledged: files.acknowledged && chunks.acknowledged, deletedCount: files.deletedCount }
}

/** Replaces the metadata and / or the name of a file (`updateById`). */
export async function updateFile(bucket: Bucket, id: ObjectId, filename: string | undefined, metadata: Record<string, unknown> | undefined): Promise<Schemas['UpdateResponse']> {
  const document = await findFile(bucket, id)
  const replacement: Document = { ...document }
  if (metadata !== undefined) {
    replacement.metadata = metadata
  }
  if (filename !== undefined) {
    replacement.filename = filename
  }
  const result = await filesCollection(bucket).replaceOne({ _id: id }, replacement)
  const ids = result.modifiedCount === 1 && result.upsertedId == null ? [id.toHexString()] : result.upsertedId != null ? [idToString(result.upsertedId)] : []
  return { wasAcknowledged: result.acknowledged, upsertedIds: ids, modifiedCount: result.modifiedCount, matchedCount: result.matchedCount }
}
