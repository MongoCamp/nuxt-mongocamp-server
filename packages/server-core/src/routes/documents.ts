import type { H3, H3Event } from 'h3'
import type { Collection, Document } from 'mongodb'
import { BSON, MongoBulkWriteError, ObjectId } from 'mongodb'
import { decodeAny, decodeAnyObject, jsonResponse, parseJsonBody } from '../bson/json'
import { convertFields, convertIdValue, convertToOperationMap, isPlainObject, pathIdFilter } from '../bson/request'
import type { ExtendedJsonMode } from '../bson/response'
import { DefaultExtendedJsonMode, documentToJson, idToString, parseExtendedJsonMode } from '../bson/response'
import { collectionOf, databaseOf, parseCollectionName } from '../collections/names'
import { auditCollectionOf } from '../collections/audit'
import { declarationInfo } from '../collections/declaration-info'
import { restoreUpdate } from '../collections/soft-delete'
import { columnNames } from '../collections/schema'
import { ConfigKeys } from '../config/definitions'
import type { Schemas } from '../api-types'
import type { AuthorizedUser } from '../auth/model'
import type { MongocampContext } from '../context'
import type { InterceptorBase, InterceptorName, ReadOperation, WriteInterceptorPayloads } from '../events/interceptors'
import { ColumnSample, exportCursor, exportFileName, exportStream, parseExportFormat } from '../documents/export'
import { importStream } from '../documents/import'
import type { Page } from '../documents/query'
import { paginatedFind, projectionFromList, readOptions, sortFromList } from '../documents/query'
import type { ScopeOptions } from '../documents/scope'
import { readScope, readScopeParts, withDeletedOf } from '../documents/scope'
import { referencesSecret, secretFieldsOf, withoutSecrets } from '../documents/secrets'
import { readDocumentBody, readJson } from '../http/body'
import { removeInternalNames } from '../http/database-errors'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { paginationHeaders, readCountMode, readPaging } from '../http/paging'
import { asObject, optionalInteger, optionalString } from '../http/validate'
import type { ConvertOptions } from '../lucene'
import { bodyFilter, filterParameter } from '../lucene'
import { booleanQuery, filterOptions, intQuery, pathParam, queryParams } from './params'

/** `DocumentRoutes.scala` and `DocumentManyRoutes.scala`: the documents of a collection with the read and write grants. */

/** The most documents an event gives as old values. */
export const MaxOldValues = 10_000

/** A write to one document by its id that found no document is 404, like reading it (2.0.0; 1.x answered with the counts 0). */
function requireMatched(count: number): void {
  if (count === 0) {
    throw MongocampError.notFound('could not find document')
  }
}

/** A page of documents without the secret fields of the collection (`documents/secrets.ts`). */
function pageResponse(page: Page, secrets: readonly string[] = []): Response {
  return jsonResponse(page.items.map(item => withoutSecrets(item, secrets)), { headers: paginationHeaders(page.info) })
}

function extendedJsonMode(params: URLSearchParams): ExtendedJsonMode {
  return parseExtendedJsonMode(params.get('extendedJson')) ?? DefaultExtendedJsonMode
}

/** A `Map[String, Any]` field of a typed body (filter, sort, projection of `MongoFindRequest`); missing is an empty map. */
function mapField(body: Record<string, unknown>, field: string, required = false): Record<string, unknown> {
  const value = body[field]
  if (value === undefined || value === null) {
    if (required) {
      throw MongocampError.decodeFailure('body', `field ${field}`)
    }
    return {}
  }
  if (!isPlainObject(value)) {
    throw MongocampError.decodeFailure('body', `field ${field}`)
  }
  return decodeAny(value) as Record<string, unknown>
}

function stringListField(body: Record<string, unknown>, field: string): string[] {
  const value = body[field]
  if (value === undefined || value === null) {
    return []
  }
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string')) {
    throw MongocampError.decodeFailure('body', `field ${field}`)
  }
  return value as string[]
}

interface UpdateResult {
  acknowledged: boolean
  modifiedCount: number
  matchedCount: number
  upsertedId: unknown
}

/** The ids of the answer of a change of one document: the id of the path when it was modified, else the id of an upsert. */
function updateResponse(result: UpdateResult, pathId?: string): Schemas['UpdateResponse'] {
  let ids: string[] = []
  if (pathId !== undefined && result.modifiedCount === 1 && (result.upsertedId === null || result.upsertedId === undefined)) {
    ids = [idToString(convertIdValue(pathId))]
  }
  else if (result.upsertedId !== null && result.upsertedId !== undefined) {
    ids = [idToString(result.upsertedId)]
  }
  return { wasAcknowledged: result.acknowledged, upsertedIds: ids, modifiedCount: result.modifiedCount, matchedCount: result.matchedCount }
}

/** The filter of the body or the Lucene filter of the query, not both; an empty filter needs `matchAll=true`. */
function manyFilter(params: URLSearchParams, bodyFilterMap: Record<string, unknown>, options: ConvertOptions): Record<string, unknown> {
  const lucene = params.get('filter')
  if (lucene !== null && Object.keys(bodyFilterMap).length > 0) {
    throw MongocampError.badRequest('send the filter in the request body or as query parameter filter, not both', ErrorCodes.ambiguousFilter)
  }
  const filter = convertFields(lucene !== null ? filterParameter(lucene, options) : bodyFilterMap)
  // an empty filter matches every document, for an HTTP API that is too easy to do by accident (a filter built from an empty list of ids)
  if (Object.keys(filter).length === 0 && !booleanQuery(params, 'matchAll', false)) {
    throw MongocampError.badRequest(
      'the filter is empty and would match all documents of the collection, send the query parameter matchAll=true if that is intended',
      ErrorCodes.emptyFilter,
    )
  }
  return filter
}

interface WriteErrorLike {
  index: number
  code: number
  errmsg?: string
  message?: string
}

/** Whether two `_id` values are the same BSON value (canonical Extended JSON), e.g. the `_id` of a body before and after the interceptors. */
function sameId(before: unknown, after: unknown): boolean {
  if (before === after) {
    return true
  }
  if (before === undefined || after === undefined) {
    return false
  }
  return BSON.EJSON.stringify({ id: before }, { relaxed: false }) === BSON.EJSON.stringify({ id: after }, { relaxed: false })
}

function writeErrorsOf(error: MongoBulkWriteError): WriteErrorLike[] {
  const errors = error.writeErrors as unknown
  return (Array.isArray(errors) ? errors : errors ? [errors] : []) as WriteErrorLike[]
}

export function registerDocumentRoutes(app: H3, context: MongocampContext): void {
  const { auth, database, events, config, interceptors } = context
  /** The filter of a request with the scopes of the `document:beforeRead` hooks (soft delete, owner, ...); unchanged without hooks. */
  const scope = (user: AuthorizedUser, collection: string, filter: Document, operation: ReadOperation, options: ScopeOptions = {}) => readScope(context, user, collection, filter, operation, options)

  /**
   * Runs the before-hooks of a write (after auth and body decoding, before the old values are read and the write is done) and answers the
   * payload with their changes. A hook that refuses the write throws, the error is answered by `toErrorResponse`.
   */
  /**
   * The insert hooks: they may change the documents, but not their number (the errors of an insert and of an import name the documents by
   * their position). A hook that does not want a document refuses the write.
   */
  const interceptInsert = async (user: AuthorizedUser, collection: string, documents: Document[], source: 'insert' | 'insertMany' | 'import', lines?: number[]) => {
    // the hooks may change the array in place: its length is taken before
    const count = documents.length
    const payload = await intercept('document:beforeInsert', user, collection, lines !== undefined ? { documents, source, lines } : { documents, source })
    if (payload.documents.length !== count) {
      throw new Error(`a document:beforeInsert interceptor changed the number of documents from ${count} to ${payload.documents.length}`)
    }
    return payload
  }
  const intercept = <N extends InterceptorName>(name: N, user: AuthorizedUser, collection: string, fields: Omit<WriteInterceptorPayloads[N], keyof InterceptorBase>): Promise<WriteInterceptorPayloads[N]> => {
    if (!interceptors.has(name)) {
      return Promise.resolve({ user: user.user, isAdmin: user.isAdmin, collectionName: collection, databaseName: '', ...fields } as WriteInterceptorPayloads[N])
    }
    const databaseName = databaseOf(database, parseCollectionName(collection)).databaseName
    return interceptors.run(name, { user: user.user, isAdmin: user.isAdmin, collectionName: collection, databaseName, ...fields } as WriteInterceptorPayloads[N])
  }

  /** The documents before a change, read only when a listener waits for them (the Scala server always read them); at most `MaxOldValues`. */
  const oldValues = async (name: 'document:update' | 'document:delete', collection: string, filter: Document): Promise<Record<string, unknown>[]> => {
    if (!events.has(name, collection)) {
      return []
    }
    // plain driver documents (numbers promoted) for the listeners in code, like the `Map[String, Any]` of the Scala server
    return collectionOf(database, collection).find(filter).limit(MaxOldValues).toArray()
  }
  const inserted = (user: AuthorizedUser, collection: string, response: Schemas['InsertResponse'], documents?: Document[]): Response => {
    events.publish('document:create', { user: user.user, collectionName: collection, insertResponse: response, ...(documents !== undefined ? { documents } : {}) })
    return jsonResponse(response)
  }
  const updated = (user: AuthorizedUser, collection: string, response: Schemas['UpdateResponse'], old: Record<string, unknown>[], source: 'replace' | 'update' | 'updateMany'): Response => {
    events.publish('document:update', { user: user.user, collectionName: collection, updateResponse: response, oldValues: old, source })
    return jsonResponse(response)
  }
  const deleted = (user: AuthorizedUser, collection: string, response: Schemas['DeleteResponse'], old: Record<string, unknown>[], softDeleted = false): Response => {
    events.publish('document:delete', { user: user.user, collectionName: collection, deleteResponse: response, oldValues: old, ...(softDeleted ? { softDeleted } : {}) })
    return jsonResponse(response)
  }
  /** Deletes the documents of the filter, or applies the update of a before-hook instead (soft delete); answers the number of documents. */
  const deleteOrInstead = async (collection: string, filter: Document, many: boolean, instead: { update: Document } | undefined): Promise<{ acknowledged: boolean, count: number }> => {
    const target = collectionOf(database, collection)
    if (instead !== undefined) {
      const result = many ? await target.updateMany(filter, instead.update) : await target.updateOne(filter, instead.update)
      return { acknowledged: result.acknowledged, count: result.matchedCount }
    }
    const result = many ? await target.deleteMany(filter) : await target.deleteOne(filter)
    return { acknowledged: result.acknowledged, count: result.deletedCount }
  }
  const base = '/mongodb/collections/:collectionName/documents'
  const collectionParam = (event: H3Event) => pathParam(event, 'collectionName')

  app.get(base, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const request = {
      filter: await scope(user, collection, convertFields(filterParameter(params.get('filter'), filterOptions(params, config))), 'list', withDeletedOf(params, user, collection)),
      sort: sortFromList(params.getAll('sort')),
      projection: projectionFromList(params.getAll('projection')),
    }
    return pageResponse(await paginatedFind(collectionOf(database, collection), request, readPaging(params), extendedJsonMode(params), readCountMode(params)), secretFieldsOf(database, collection))
  })

  app.get(`${base}/count`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const filter = await scope(user, collection, convertFields(filterParameter(params.get('filter'), filterOptions(params, config))), 'count', withDeletedOf(params, user, collection))
    return jsonResponse({ count: await collectionOf(database, collection).countDocuments(filter) } satisfies Schemas['CountResponse'])
  })

  app.post(`${base}/count`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const body = asObject(await readJson(event))
    const filter = await scope(user, collection, convertFields(bodyFilter(optionalString(body, 'filter'), filterOptions(params, config))), 'count', withDeletedOf(params, user, collection))
    return jsonResponse({ count: await collectionOf(database, collection).countDocuments(filter) } satisfies Schemas['CountResponse'])
  })

  app.post(`${base}/search`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const mode = extendedJsonMode(params)
    const body = asObject(await readJson(event))
    const request = {
      filter: await scope(user, collection, convertFields(bodyFilter(optionalString(body, 'filter'), filterOptions(params, config))), 'search', withDeletedOf(params, user, collection)),
      sort: sortFromList(stringListField(body, 'sort')),
      projection: projectionFromList(stringListField(body, 'projection')),
    }
    return pageResponse(await paginatedFind(collectionOf(database, collection), request, readPaging(params), mode, readCountMode(params)), secretFieldsOf(database, collection))
  })

  app.post(base, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const mode = extendedJsonMode(params)
    const body = asObject(await readJson(event))
    const request = {
      filter: await scope(user, collection, convertFields(mapField(body, 'filter', true)), 'search', withDeletedOf(params, user, collection)),
      sort: mapField(body, 'sort', true),
      projection: mapField(body, 'projection', true),
    }
    if (referencesSecret(request.projection, secretFieldsOf(database, collection))) {
      throw MongocampError.badRequest('the projection must not read the password of the users collection')
    }
    return pageResponse(await paginatedFind(collectionOf(database, collection), request, readPaging(params), mode, readCountMode(params)), secretFieldsOf(database, collection))
  })

  app.put(base, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const { documents } = await interceptInsert(user, collection, [await readDocumentBody(event)], 'insert')
    const result = await collectionOf(database, collection).insertOne(documents[0]!)
    return inserted(user, collection, { wasAcknowledged: result.acknowledged, insertedIds: [idToString(result.insertedId)] }, documents)
  })

  app.get(`${base}/:documentId`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const mode = extendedJsonMode(params)
    // not by the ObjectId only: a document can have any value as id
    const filter = await scope(user, collection, pathIdFilter(pathParam(event, 'documentId')), 'get', withDeletedOf(params, user, collection))
    const document = await collectionOf(database, collection).findOne(filter, readOptions)
    if (!document) {
      throw MongocampError.notFound('could not find document')
    }
    return jsonResponse(withoutSecrets(documentToJson(document, mode), secretFieldsOf(database, collection)))
  })

  app.delete(`${base}/:documentId`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const { filter, instead } = await intercept('document:beforeDelete', user, collection, { filter: await scope(user, collection, pathIdFilter(pathParam(event, 'documentId')), 'write'), many: false })
    const old = await oldValues('document:delete', collection, filter)
    const result = await deleteOrInstead(collection, filter, false, instead)
    requireMatched(result.count)
    return deleted(user, collection, { wasAcknowledged: result.acknowledged, deletedCount: result.count }, old.slice(0, result.count), instead !== undefined)
  })

  app.patch(`${base}/:documentId`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const id = pathParam(event, 'documentId')
    const body = await readDocumentBody(event)
    // the hooks change the body in place: its id is taken before
    const bodyId = body._id
    const { filter, document, onNoMatch } = await intercept('document:beforeReplace', user, collection, { filter: await scope(user, collection, pathIdFilter(id), 'write'), document: body })
    // the id of the path decides which document is replaced, an interceptor must not change the id of the stored document
    if (!sameId(bodyId, document._id)) {
      throw MongocampError.badRequest('an interceptor must not change the _id of a replaced document')
    }
    const old = await oldValues('document:update', collection, filter)
    const result = await collectionOf(database, collection).replaceOne(filter, document)
    if (result.matchedCount === 0) {
      await onNoMatch?.()
    }
    requireMatched(result.matchedCount)
    return updated(user, collection, updateResponse(result, id), old.slice(0, 1), 'replace')
  })

  app.patch(`${base}/:documentId/partial`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const id = pathParam(event, 'documentId')
    const { filter, update, onNoMatch } = await intercept('document:beforeUpdate', user, collection, { filter: await scope(user, collection, pathIdFilter(id), 'write'), update: convertToOperationMap(await readDocumentBody(event)), many: false })
    const old = await oldValues('document:update', collection, filter)
    const result = await collectionOf(database, collection).updateOne(filter, update)
    if (result.matchedCount === 0) {
      await onNoMatch?.()
    }
    requireMatched(result.matchedCount)
    return updated(user, collection, updateResponse(result, id), old.slice(0, 1), 'update')
  })

  // `DocumentExportRoutes.scala`: a download that is written while the cursor delivers the documents
  /** The export of GET (parameters in the query) and POST (filter, sort, projection and limit in the body, no URL limit). */
  const exportResponse = async (user: AuthorizedUser, collection: string, params: URLSearchParams, request: { filter: Record<string, unknown>, sort: string[], projection: string[], limit: number | undefined }): Promise<Response> => {
    const format = parseExportFormat(params.get('format'))
    // a csv export is for spreadsheets: plain values unless Extended JSON is asked for
    const mode = parseExtendedJsonMode(params.get('extendedJson')) ?? (format === 'csv' ? 'plain' : DefaultExtendedJsonMode)
    if (request.limit !== undefined && request.limit <= 0) {
      throw MongocampError.badRequest('limit has to be greater than 0')
    }
    const scoped = await readScopeParts(context, user, collection, convertFields(request.filter), 'export', withDeletedOf(params, user, collection))
    const query = {
      filter: scoped.filter,
      sort: sortFromList(request.sort),
      projection: projectionFromList(request.projection),
      limit: request.limit,
    }
    const target = collectionOf(database, collection)
    const secrets = secretFieldsOf(database, collection)
    let columns: string[] = []
    if (format === 'csv') {
      columns = request.projection.length > 0 ? request.projection : await columnNames(target, ColumnSample, scoped.scope)
      if (request.projection.length === 0 && columns.includes('_id')) {
        columns = ['_id', ...columns.filter(column => column !== '_id')]
      }
      columns = columns.filter(column => !secrets.includes(column))
    }
    const trailer = booleanQuery(params, 'trailer', false)
    return new Response(exportStream(exportCursor(target, query), format, columns, { mode, secrets, trailer }), {
      headers: {
        'content-type': 'text/plain; charset=UTF-8',
        'content-disposition': `attachment; filename="${exportFileName(collection, format)}"`,
      },
    })
  }

  app.get(`${base}/export`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const filter = filterParameter(params.get('filter'), filterOptions(params, config))
    return exportResponse(user, collection, params, { filter, sort: params.getAll('sort'), projection: params.getAll('projection'), limit: intQuery(params, 'limit') })
  })

  app.post(`${base}/export`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const body = asObject(await readJson(event))
    return exportResponse(user, collection, params, {
      filter: bodyFilter(optionalString(body, 'filter'), filterOptions(params, config)),
      sort: stringListField(body, 'sort'),
      projection: stringListField(body, 'projection'),
      limit: optionalInteger(body, 'limit'),
    })
  })

  // `DocumentImportRoutes.scala`: one document per line, read as a stream, limited by IMPORT_MAX_BYTES
  app.post(`${base}/import`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const maxBytes = context.config.number(ConfigKeys.ImportMaxBytes)
    const length = Number(event.req.headers.get('content-length') ?? Number.NaN)
    if (Number.isFinite(length) && length > maxBytes) {
      throw new MongocampError('the body of the request is greater than IMPORT_MAX_BYTES', 413)
    }
    // all or nothing (2.0.0): an aborted import deletes what it stored before
    // the hooks see the valid documents of each batch; one that refuses aborts the import, which deletes the batches stored before
    const beforeBatch = interceptors.has('document:beforeInsert')
      ? async (documents: Document[], lines: number[]) => (await interceptInsert(user, collection, documents, 'import', lines)).documents
      : undefined
    const state = await importStream(collectionOf(database, collection), event.req.body, maxBytes, beforeBatch)
    // published after the import is complete, an aborted import has no event
    if (state.storedIds.length > 0) {
      const insertedIds = state.storedIdTexts
      events.publish('document:create', { user: user.user, collectionName: collection, insertResponse: { wasAcknowledged: true, insertedIds, insertedCount: insertedIds.length, errors: [] } })
    }
    return jsonResponse(state.response satisfies Schemas['ImportResponse'])
  })

  app.put(`${base}/many/insert`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const ordered = booleanQuery(queryParams(event), 'ordered', true)
    const body = await readJson(event)
    if (!Array.isArray(body)) {
      throw MongocampError.decodeFailure('body')
    }
    if (body.length === 0) {
      throw MongocampError.badRequest('the list of documents to insert is empty', ErrorCodes.emptyBatch)
    }
    const { documents } = await interceptInsert(user, collection, body.map(entry => convertFields(decodeAnyObject(entry))), 'insertMany')
    const target = collectionOf(database, collection)
    if (ordered) {
      const result = await target.insertMany(documents)
      const ids = Object.keys(result.insertedIds).map(Number).sort((a, b) => a - b).map(index => idToString(result.insertedIds[index]))
      return inserted(user, collection, { wasAcknowledged: result.acknowledged, insertedIds: ids, insertedCount: ids.length, errors: [] }, documents)
    }
    // the ids are set here, the database does not report the ids of the documents that were stored when others failed
    const withIds: Document[] = documents.map(document => ('_id' in document ? document : { ...document, _id: new ObjectId() }))
    try {
      await target.insertMany(withIds, { ordered: false })
      const ids = withIds.map(document => idToString(document._id))
      return inserted(user, collection, { wasAcknowledged: true, insertedIds: ids, insertedCount: ids.length, errors: [] }, withIds)
    }
    catch (error) {
      if (!(error instanceof MongoBulkWriteError) || writeErrorsOf(error).length === 0) {
        throw error
      }
      const errors = writeErrorsOf(error)
        .map(writeError => ({ index: Number(writeError.index), code: Number(writeError.code), message: removeInternalNames(writeError.errmsg ?? writeError.message ?? '') }))
        .sort((a, b) => a.index - b.index)
      const failed = new Set(errors.map(entry => entry.index))
      const ids = withIds.filter((_, index) => !failed.has(index)).map(document => idToString(document._id))
      return inserted(user, collection, { wasAcknowledged: true, insertedIds: ids, insertedCount: ids.length, errors }, withIds.filter((_, index) => !failed.has(index)))
    }
  })

  app.patch(`${base}/many/update`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const body = asObject(await readJson(event))
    const document = mapField(body, 'document', true)
    const params = queryParams(event)
    const { filter, update } = await intercept('document:beforeUpdate', user, collection, {
      filter: await scope(user, collection, manyFilter(params, mapField(body, 'filter'), filterOptions(params, config)), 'write'),
      update: convertToOperationMap(convertFields(document)),
      many: true,
    })
    const old = await oldValues('document:update', collection, filter)
    const result = await collectionOf(database, collection).updateMany(filter, update)
    return updated(user, collection, updateResponse(result), old, 'updateMany')
  })

  app.delete(`${base}/many/delete`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const text = await event.req.text()
    const bodyMap = text.trim() === '' ? {} : decodeAnyObject(parseJsonBody(text))
    const params = queryParams(event)
    const { filter, instead } = await intercept('document:beforeDelete', user, collection, { filter: await scope(user, collection, manyFilter(params, bodyMap, filterOptions(params, config)), 'write'), many: true })
    const old = await oldValues('document:delete', collection, filter)
    const result = await deleteOrInstead(collection, filter, true, instead)
    return deleted(user, collection, { wasAcknowledged: result.acknowledged, deletedCount: result.count }, old, instead !== undefined)
  })

  // 2.3.0: a soft-deleted document back (collections declared with softDelete)
  app.post(`${base}/:documentId/restore`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const declared = context.collections.resolve(context, collection)
    if (declared?.behaviours.softDelete === undefined) {
      throw MongocampError.notFound(`the collection ${collection} has no soft delete (declare it with softDelete: true)`)
    }
    const id = pathParam(event, 'documentId')
    const filter = await scope(user, collection, pathIdFilter(id), 'restore')
    const old = events.has('document:restore', collection) ? await collectionOf(database, collection).find(filter).limit(1).toArray() : []
    const result = await collectionOf(database, collection).updateOne(filter, restoreUpdate(declared.behaviours, { now: new Date(), userId: user.user.userId }))
    if (result.matchedCount === 0) {
      throw MongocampError.notFound('could not find a deleted document with this id')
    }
    const response = updateResponse(result, id)
    events.publish('document:restore', { user: user.user, collectionName: collection, updateResponse: response, oldValues: old })
    return jsonResponse(response)
  })

  // 2.3.0: what the clients need to know of a declared collection (the typed composable sends versions and leaves out system fields)
  app.get('/mongodb/collections/:collectionName/declaration', async (event) => {
    const collection = collectionParam(event)
    await auth.requireCollection(event.req, collection, 'read')
    const declared = context.collections.resolve(context, collection)
    if (declared === undefined) {
      throw MongocampError.notFound(`the collection ${collection} is not declared`)
    }
    return jsonResponse(declarationInfo(declared))
  })

  /** The declaration of an audited collection, 404 with the hint to the flag otherwise. */
  const auditedOf = (collection: string) => {
    const declared = context.collections.resolve(context, collection)
    if (declared?.behaviours.audit === undefined) {
      throw MongocampError.notFound(`the collection ${collection} has no audit (declare it with audit: true)`)
    }
    return declared
  }
  const auditPage = async (params: URLSearchParams, filter: Document): Promise<Response> => {
    const page = await paginatedFind(auditCollectionOf(context) as unknown as Collection, { filter, sort: { at: -1, _id: -1 }, projection: {} }, readPaging(params), extendedJsonMode(params), readCountMode(params))
    return pageResponse(page)
  }

  // 2.3.0: the audit records of a document, newest first; for the users who can read the document (administrators also of deleted ones)
  app.get(`${base}/:documentId/history`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const declared = auditedOf(collection)
    const params = queryParams(event)
    const idFilter = pathIdFilter(pathParam(event, 'documentId'))
    const readable = await collectionOf(database, collection).findOne(await scope(user, collection, idFilter, 'get'), { projection: { _id: 1 } })
    if (readable === null && !user.canAdministrate(collection)) {
      throw MongocampError.notFound('could not find document')
    }
    const documentId = readable !== null ? readable._id : idFilter._id
    return auditPage(params, { collection: declared.definition.name, database: declared.databaseName, documentId })
  })

  // 2.3.0: the audit records of a collection, newest first (administrators of the collection); `since` an ISO time, `operation` one kind
  app.get('/mongodb/collections/:collectionName/history', async (event) => {
    const collection = collectionParam(event)
    await auth.requireCollection(event.req, collection, 'administrate')
    const declared = auditedOf(collection)
    const params = queryParams(event)
    const filter: Document = { collection: declared.definition.name, database: declared.databaseName }
    const since = params.get('since')
    if (since !== null && since !== '') {
      const time = new Date(since)
      if (Number.isNaN(time.getTime())) {
        throw MongocampError.decodeFailure('query parameter since', 'an ISO date or time')
      }
      filter.at = { $gte: time }
    }
    const operation = params.get('operation')
    if (operation !== null && operation !== '') {
      filter.operation = operation
    }
    return auditPage(params, filter)
  })
}
