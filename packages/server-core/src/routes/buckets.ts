import type { H3, H3Event } from 'h3'
import type { Schemas } from '../api-types'
import { decodeAny, jsonResponse } from '../bson/json'
import { convertIdField, isPlainObject } from '../bson/request'
import { collectionNames } from '../collections/names'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { bucketInformation, bucketNames, bucketOf, chunksCollection, deleteFile, downloadResponse, fileInformation, filesCollection, findFile, findFiles, jsonMapParameter, updateFile, uploadFile } from '../gridfs/files'
import { checkDeniedFilterOperators } from '../documents/pipeline-guard'
import { MongocampError } from '../http/errors'
import { limitPaging, paginationHeaders, readCountMode, readPaging } from '../http/paging'
import { asObject, optionalString } from '../http/validate'
import { bodyFilter } from '../lucene'
import { projectionFromList, sortFromList } from '../documents/query'
import { filterOptions, pathParam, queryParams, readJson } from '../http/input'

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
    return { name, user: user.user, bucket: bucketOf(database, name) }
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
    const names = bucketNames(await collectionNames(database.db()))
    return jsonResponse(names.filter(name => user.isAdmin || readable.includes('*') || readable.includes(name)))
  })

  app.get(base, async (event) => {
    const { name, bucket } = await authorized(event, 'read')
    await requireExisting(bucket, name)
    return jsonResponse(await bucketInformation(bucket, name))
  })

  app.delete(base, async (event) => {
    const { bucket, name, user } = await authorized(event, 'write')
    await requireExisting(bucket, name)
    await filesCollection(bucket).drop().catch(() => false)
    await chunksCollection(bucket).drop().catch(() => false)
    events.publish('bucket:drop', { user, bucketName: name })
    return jsonResponse({ value: true } satisfies Schemas['JsonValue_Boolean'])
  })

  app.delete(`${base}/clear`, async (event) => {
    const { bucket, name, user } = await authorized(event, 'write')
    await requireExisting(bucket, name)
    await filesCollection(bucket).deleteMany({})
    const chunks = await chunksCollection(bucket).deleteMany({})
    events.publish('bucket:clear', { user, bucketName: name })
    return jsonResponse({ value: chunks.acknowledged } satisfies Schemas['JsonValue_Boolean'])
  })

  const filesResponse = (page: Awaited<ReturnType<typeof findFiles>>) => jsonResponse(page.items, { headers: paginationHeaders(page.info) })
  /**
   * The files of a filter: the operators of `FILTER_OPERATORS_DENIED` are refused here too (2.5.0), as for documents; `PAGING_MAX_ROWS`
   * applies like for documents (2.6.0).
   */
  const files = (bucket: Parameters<typeof findFiles>[0], request: Parameters<typeof findFiles>[1], params: URLSearchParams) => {
    checkDeniedFilterOperators([request.filter, request.projection], config.list(ConfigKeys.FilterOperatorsDenied))
    return findFiles(bucket, request, limitPaging(readPaging(params), config.number(ConfigKeys.PagingMaxRows)), readCountMode(params))
  }

  app.get(`${base}/files`, async (event) => {
    const { bucket } = await authorized(event, 'read')
    const params = queryParams(event)
    const request = { filter: jsonMapParameter(params.get('filter')), sort: jsonMapParameter(params.get('sort')), projection: jsonMapParameter(params.get('projection')) }
    return filesResponse(await files(bucket, request, params))
  })

  app.post(`${base}/files`, async (event) => {
    const { bucket } = await authorized(event, 'read')
    const body = asObject(await readJson(event))
    const request = { filter: mapField(body, 'filter'), sort: mapField(body, 'sort'), projection: mapField(body, 'projection') }
    const params = queryParams(event)
    return filesResponse(await files(bucket, request, params))
  })

  // 2.6.0: a Lucene filter like the search of documents, in the body (no URL limit)
  app.post(`${base}/files/search`, async (event) => {
    const { bucket } = await authorized(event, 'read')
    const params = queryParams(event)
    const body = asObject(await readJson(event))
    const request = {
      filter: bodyFilter(optionalString(body, 'filter'), filterOptions(params, config)),
      sort: sortFromList(stringList(body, 'sort')),
      projection: projectionFromList(stringList(body, 'projection')),
    }
    return filesResponse(await files(bucket, request, params))
  })

  app.put(`${base}/files`, async (event) => {
    const { bucket, name, user } = await authorized(event, 'write')
    const id = await uploadFile(bucket, event.req, queryParams(event).get('fileName') ?? undefined, context.config.number(ConfigKeys.GridfsUploadMaxBytes))
    const response = { wasAcknowledged: true, insertedIds: [id.toHexString()] } satisfies Schemas['InsertResponse']
    events.publish('file:create', { user, bucketName: name, insertResponse: response })
    return jsonResponse(response)
  })

  app.get(`${base}/files/:fileId`, async (event) => {
    const { bucket } = await authorized(event, 'read')
    return jsonResponse(fileInformation(await findFile(bucket, fileId(event))))
  })

  app.get(`${base}/files/:fileId/file`, async (event) => {
    const { bucket } = await authorized(event, 'read')
    const document = await findFile(bucket, fileId(event))
    return downloadResponse(bucket, document, config.string(ConfigKeys.FileCacheAge))
  })

  app.delete(`${base}/files/:fileId`, async (event) => {
    const { bucket, name, user } = await authorized(event, 'write')
    const response = await deleteFile(bucket, fileId(event))
    if (response.deletedCount === 0) {
      // like reading a missing file (2.0.0; 1.x answered deletedCount 0)
      throw MongocampError.notFound('could not find document')
    }
    events.publish('file:delete', { user, bucketName: name, deleteResponse: response })
    return jsonResponse(response)
  })

  app.patch(`${base}/files/:fileId`, async (event) => {
    const { bucket, name, user } = await authorized(event, 'write')
    const id = fileId(event)
    const body = asObject(await readJson(event))
    const filename = body.filename
    if (filename !== undefined && filename !== null && typeof filename !== 'string') {
      throw MongocampError.decodeFailure('body', 'field filename')
    }
    const metadata = body.metadata === undefined || body.metadata === null ? undefined : mapField(body, 'metadata')
    const response = await updateFile(bucket, id, filename ?? undefined, metadata)
    events.publish('file:update', { user, bucketName: name, updateResponse: response })
    return jsonResponse(response)
  })
}
