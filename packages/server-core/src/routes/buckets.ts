import type { H3, H3Event } from 'h3'
import type { Schemas } from '../api-types'
import { decodeAny, jsonResponse } from '../bson/json'
import { convertIdField, isPlainObject } from '../bson/request'
import { collectionNames } from '../collections/names'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { bucketInformation, bucketNames, bucketOf, chunksCollection, deleteFile, downloadResponse, fileInformation, filesCollection, findFile, findFiles, jsonMapParameter, updateFile, uploadFileWithInfo } from '../gridfs/files'
import { checkedMetadata, fileScope } from '../gridfs/declarations'
import { acceptedMimeType } from '../gridfs/sniff'
import { createLink, linkSeconds, rotateLinkSalt, verifyLink } from '../gridfs/links'
import { deleteVariants, dropVariants, resolveVariant, variantFromKey, variantKey, variantQuery, variantResponse, VariantsSuffix } from '../gridfs/variants'
import type { VariantParams } from '../gridfs/declarations'
import type { Document } from 'mongodb'
import { getPath } from '../collections/protect'
import { ErrorCodes } from '../http/error-codes'
import { lookup } from 'mime-types'
import { checkDeniedFilterOperators } from '../documents/pipeline-guard'
import { MongocampError } from '../http/errors'
import { limitPaging, paginationHeaders, readCountMode, readPaging } from '../http/paging'
import { asObject, optionalString } from '../http/validate'
import { bodyFilter } from '../lucene'
import { projectionFromList, sortFromList } from '../documents/query'
import { filterOptions, pathParam, queryParams, readJson, readOptionalJson } from '../http/input'

/** A map field of a typed body; a missing field is an empty map. */
function mapField(body: Record<string, unknown>, field: string): Record<string, unknown> {
  const value = body[field]
  if (value === undefined || value === null) {
    return {}
  }
  if (!isPlainObject(value)) {
    throw MongocampError.decodeFailure('body', `field ${field}`)
  }
  return decodeAny(value) as Record<string, unknown>
}

/** A list of texts of a body (sort, projection); missing is empty. */
function stringList(body: Record<string, unknown>, field: string): string[] {
  const value = body[field]
  if (value === undefined || value === null) {
    return []
  }
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string')) {
    throw MongocampError.decodeFailure('body', `field ${field}`)
  }
  return value as string[]
}

/** `BucketRoutes.scala` and `BucketFileRoutes.scala`: buckets and their files with the bucket grants. */
export function registerBucketRoutes(app: H3, context: MongocampContext): void {
  const { auth, database, config, events } = context
  const base = '/mongodb/buckets/:bucketName'

  const bucketParam = (event: H3Event) => pathParam(event, 'bucketName')
  const authorized = async (event: H3Event, right: 'read' | 'write') => {
    const name = bucketParam(event)
    const user = await auth.requireBucket(event.req, name, right)
    // 2.11.0: the declaration of the bucket (limits, types, metadata, rules), undefined for an undeclared one
    return { name, user: user.user, authorizedUser: user, bucket: bucketOf(database, name), declared: context.buckets.resolve(context, name) }
  }
  /**
   * 3.0.0 (security review M1): drop, clear and the revocation of every link reach the files of all users; in a declared bucket with
   * `owner` or `access` they need the administrate right of the bucket.
   */
  const wholeBucket = async (event: H3Event) => {
    const access = await authorized(event, 'write')
    if (access.declared !== undefined && (access.declared.ownerField !== undefined || access.declared.access !== undefined)
      && !access.authorizedUser.hasBucketRight(access.name, 'administrate')) {
      throw MongocampError.forbidden(`the bucket ${access.name} has owner or access rules: dropping, clearing or revoking its links needs the administrate right`, ErrorCodes.accessDenied)
    }
    return access
  }
  const fileId = (event: H3Event) => convertIdField(pathParam(event, 'fileId'))
  /** 404 for a bucket without its files collection (2.0.0; 1.x answered with zero values or true). */
  const requireExisting = async (bucket: ReturnType<typeof bucketOf>, name: string) => {
    const files = filesCollection(bucket)
    const found = await database.db(files.dbName).listCollections({ name: files.collectionName }, { nameOnly: true }).toArray()
    if (found.length === 0) {
      throw MongocampError.notFound(`the bucket ${name} does not exist`)
    }
  }

  app.get('/mongodb/buckets', async (event) => {
    const user = await auth.authenticate(event.req)
    const readable = user.bucketGrants.filter(grant => grant.read).map(grant => grant.name)
    const all = bucketNames(await collectionNames(database.db()))
    // 2.11.0: the stored image variants of a bucket are part of it, no bucket of their own
    const names = all.filter(name => !(name.endsWith(VariantsSuffix) && all.includes(name.slice(0, -VariantsSuffix.length))))
    return jsonResponse(names.filter(name => user.isAdmin || readable.includes('*') || readable.includes(name)))
  })

  app.get(base, async (event) => {
    const { name, bucket, declared } = await authorized(event, 'read')
    await requireExisting(bucket, name)
    // 2.11.0: whether the bucket is declared, and the file references of the declared collections to it
    const referencedBy = context.collections.all().flatMap(entry => entry.refs
      .filter(ref => ref.bucket !== undefined && bucketOf(database, ref.bucket).name === bucket.name && bucketOf(database, ref.bucket).db.databaseName === bucket.db.databaseName)
      .map(ref => ({
        collection: entry.definition.database !== undefined ? `${entry.definition.database}:${entry.definition.name}` : entry.definition.name,
        database: entry.databaseName,
        field: ref.field,
        many: ref.many ?? false,
      })))
    return jsonResponse({ ...await bucketInformation(bucket, name), declared: declared !== undefined, referencedBy } satisfies Schemas['BucketInformation'])
  })

  app.delete(base, async (event) => {
    const { bucket, name, user } = await wholeBucket(event)
    await requireExisting(bucket, name)
    await filesCollection(bucket).drop().catch(() => false)
    await chunksCollection(bucket).drop().catch(() => false)
    await dropVariants(bucket)
    events.publish('bucket:drop', { user, bucketName: name })
    return jsonResponse({ value: true } satisfies Schemas['JsonValue_Boolean'])
  })

  app.delete(`${base}/clear`, async (event) => {
    const { bucket, name, user } = await wholeBucket(event)
    await requireExisting(bucket, name)
    await filesCollection(bucket).deleteMany({})
    const chunks = await chunksCollection(bucket).deleteMany({})
    await dropVariants(bucket)
    events.publish('bucket:clear', { user, bucketName: name })
    return jsonResponse({ value: chunks.acknowledged } satisfies Schemas['JsonValue_Boolean'])
  })

  const filesResponse = (page: Awaited<ReturnType<typeof findFiles>>) => jsonResponse(page.items, { headers: paginationHeaders(page.info) })
  /**
   * The files of a filter: the operators of `FILTER_OPERATORS_DENIED` are refused here too (2.5.0), as for documents; `PAGING_MAX_ROWS`
   * applies like for documents (2.6.0).
   */
  const files = async (access: Awaited<ReturnType<typeof authorized>>, request: Parameters<typeof findFiles>[1], params: URLSearchParams) => {
    checkDeniedFilterOperators([request.filter, request.projection], config.list(ConfigKeys.FilterOperatorsDenied))
    const scope = await fileScope(access.declared, access.authorizedUser, access.name, 'read')
    return findFiles(access.bucket, request, limitPaging(readPaging(params), config.number(ConfigKeys.PagingMaxRows)), readCountMode(params), scope)
  }

  app.get(`${base}/files`, async (event) => {
    const access = await authorized(event, 'read')
    const params = queryParams(event)
    const request = { filter: jsonMapParameter(params.get('filter')), sort: jsonMapParameter(params.get('sort')), projection: jsonMapParameter(params.get('projection')) }
    return filesResponse(await files(access, request, params))
  })

  app.post(`${base}/files`, async (event) => {
    const access = await authorized(event, 'read')
    const body = asObject(await readJson(event))
    const request = { filter: mapField(body, 'filter'), sort: mapField(body, 'sort'), projection: mapField(body, 'projection') }
    const params = queryParams(event)
    return filesResponse(await files(access, request, params))
  })

  // 2.6.0: a Lucene filter like the search of documents, in the body (no URL limit)
  app.post(`${base}/files/search`, async (event) => {
    const access = await authorized(event, 'read')
    const params = queryParams(event)
    const body = asObject(await readJson(event))
    const request = {
      filter: bodyFilter(optionalString(body, 'filter'), filterOptions(params, config)),
      sort: sortFromList(stringList(body, 'sort')),
      projection: projectionFromList(stringList(body, 'projection')),
    }
    return filesResponse(await files(access, request, params))
  })

  app.put(`${base}/files`, async (event) => {
    const { bucket, name, user, authorizedUser, declared } = await authorized(event, 'write')
    const global = context.config.number(ConfigKeys.GridfsUploadMaxBytes)
    // 2.11.0: the smaller of the limits of the bucket and of the server
    const declaredMax = declared?.definition.maxBytes
    const limit = declaredMax !== undefined && (global === 0 || declaredMax < global) ? declaredMax : global
    const upload = await uploadFileWithInfo(bucket, event.req, queryParams(event).get('fileName') ?? undefined, limit, limit === declaredMax ? `maxBytes of the bucket ${name} (${declaredMax})` : 'GRIDFS_UPLOAD_MAX_BYTES')
    const id = upload.id
    if (declared !== undefined) {
      try {
        const mimeTypes = declared.definition.mimeTypes
        if (mimeTypes !== undefined && acceptedMimeType(upload.head, lookup(upload.fileName) || undefined, mimeTypes) === undefined) {
          throw new MongocampError(`the content of ${upload.fileName} is no ${mimeTypes.join(', ')} (bucket ${name})`, 415, ErrorCodes.unsupportedMediaType)
        }
        const metadata = await checkedMetadata(declared, authorizedUser, name, { filename: upload.fileName, metadata: upload.metadata }, 'create')
        await filesCollection(bucket).updateOne({ _id: id }, { $set: { metadata } })
      }
      catch (error) {
        await deleteFile(bucket, id)
        throw error
      }
    }
    const response = { wasAcknowledged: true, insertedIds: [id.toHexString()] } satisfies Schemas['InsertResponse']
    events.publish('file:create', { user, bucketName: name, insertResponse: response })
    return jsonResponse(response)
  })

  /** The file of the path in the scope of the caller (declared buckets, 2.11.0); 404 otherwise. */
  const scopedFile = async (access: Awaited<ReturnType<typeof authorized>>, event: H3Event, operation: 'read' | 'update' | 'delete') =>
    findFile(access.bucket, fileId(event), await fileScope(access.declared, access.authorizedUser, access.name, operation))

  app.get(`${base}/files/:fileId`, async (event) => {
    const access = await authorized(event, 'read')
    return jsonResponse(fileInformation(await scopedFile(access, event, 'read')))
  })

  /** The file, or an image variant of it (2.11.0, `?w=…&format=…` of a declared bucket with variants). */
  const fileResponse = async (bucket: ReturnType<typeof bucketOf>, document: Document, variant: VariantParams | undefined) =>
    variant === undefined
      ? downloadResponse(bucket, document, config.string(ConfigKeys.FileCacheAge))
      : variantResponse(bucket, document, variant, config.string(ConfigKeys.FileCacheAge))

  app.get(`${base}/files/:fileId/file`, async (event) => {
    const access = await authorized(event, 'read')
    const query = variantQuery(queryParams(event))
    // the parameters first: a wrong variant is a 400 also for a missing file
    const variant = query !== undefined ? resolveVariant(access.declared, access.name, query) : undefined
    const document = await scopedFile(access, event, 'read')
    return fileResponse(access.bucket, document, variant)
  })

  // 2.11.0: a signed link that downloads the file (or a variant) without a token until it expires; needs the read grant and scope
  app.post(`${base}/files/:fileId/link`, async (event) => {
    const access = await authorized(event, 'read')
    const body = await readOptionalJson(event)
    const options = body === undefined ? {} : asObject(body)
    const seconds = linkSeconds(context, options.expiresIn)
    let variant: string | undefined
    if (options.variant !== undefined && options.variant !== null) {
      if (!isPlainObject(options.variant) || !Object.values(options.variant).every(value => typeof value === 'string' || typeof value === 'number')) {
        throw MongocampError.decodeFailure('body', 'field variant: an object like { w: 320, format: "webp" } or { preset: "thumb" }')
      }
      const query = Object.fromEntries(Object.entries(options.variant).map(([key, value]) => [key, String(value)]))
      variant = variantKey(resolveVariant(access.declared, access.name, query))
    }
    const document = await scopedFile(access, event, 'read')
    const link = await createLink(context, access.bucket, access.name, document._id, seconds, variant)
    return jsonResponse({ token: link.token, url: link.url, expiresAt: link.expiresAt.toISOString() } satisfies Schemas['FileLink'])
  })

  // 2.11.0: revokes every signed link of the bucket (a new salt)
  app.delete(`${base}/links`, async (event) => {
    const { bucket } = await wholeBucket(event)
    await rotateLinkSalt(context, bucket)
    return jsonResponse({ value: true } satisfies Schemas['JsonValue_Boolean'])
  })

  // 2.11.0: the download of a signed link, without authentication: 403 for a changed or revoked token, 410 when it expired
  app.get('/files/signed/:token', async (event) => {
    const link = await verifyLink(context, pathParam(event, 'token'), name => bucketOf(database, name))
    if (link.v !== undefined && context.buckets.resolve(context, link.b)?.definition.variants === undefined) {
      throw MongocampError.badRequest(`the bucket ${link.b} has no image variants (any more)`)
    }
    const document = await findFile(link.bucket, link.fileId)
    // the variant of a link was checked when the link was created, and is signed
    const response = await fileResponse(link.bucket, document, link.v !== undefined ? variantFromKey(link.v) : undefined)
    // a signed link is a capability: no shared caches, no referrer leaking it further
    response.headers.set('cache-control', 'private, max-age=0')
    response.headers.set('referrer-policy', 'no-referrer')
    // served without authentication: an uploaded SVG or HTML must not run scripts on the origin of the API
    response.headers.set('content-security-policy', 'default-src \'none\'; style-src \'unsafe-inline\'; sandbox')
    response.headers.set('x-content-type-options', 'nosniff')
    return response
  })

  app.delete(`${base}/files/:fileId`, async (event) => {
    const access = await authorized(event, 'write')
    const { bucket, name, user } = access
    if (access.declared !== undefined) {
      await scopedFile(access, event, 'delete')
    }
    const response = await deleteFile(bucket, fileId(event))
    if (response.deletedCount > 0) {
      await deleteVariants(bucket, fileId(event))
    }
    if (response.deletedCount === 0) {
      // like reading a missing file (2.0.0; 1.x answered deletedCount 0)
      throw MongocampError.notFound('could not find document')
    }
    events.publish('file:delete', { user, bucketName: name, deleteResponse: response })
    return jsonResponse(response)
  })

  app.patch(`${base}/files/:fileId`, async (event) => {
    const access = await authorized(event, 'write')
    const { bucket, name, user, declared } = access
    const id = fileId(event)
    const body = asObject(await readJson(event))
    const filename = body.filename
    if (filename !== undefined && filename !== null && typeof filename !== 'string') {
      throw MongocampError.decodeFailure('body', 'field filename')
    }
    let metadata = body.metadata === undefined || body.metadata === null ? undefined : mapField(body, 'metadata')
    if (declared !== undefined) {
      const stored = await scopedFile(access, event, 'update')
      if (metadata !== undefined) {
        const storedOwner = declared.ownerField !== undefined && stored.metadata !== undefined ? getPath(stored.metadata as Record<string, unknown>, declared.ownerField) : undefined
        metadata = await checkedMetadata(declared, access.authorizedUser, name, { filename: filename ?? String(stored.filename ?? ''), metadata, storedOwner }, 'update')
      }
    }
    const response = await updateFile(bucket, id, filename ?? undefined, metadata)
    events.publish('file:update', { user, bucketName: name, updateResponse: response })
    return jsonResponse(response)
  })
}
