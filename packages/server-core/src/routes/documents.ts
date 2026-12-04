import type { H3, H3Event } from 'h3'
import type { Document } from 'mongodb'
import { convertedJsonResponse, decodeAnyObject, jsonResponse } from '../bson/json'
import { convertFields, convertToOperationMap, isPlainObject, pathIdFilter } from '../bson/request'
import type { ExtendedJsonMode } from '../bson/response'
import { DefaultExtendedJsonMode, documentToJson, parseExtendedJsonMode } from '../bson/response'
import { collectionOf } from '../collections/names'
import { declarationInfo } from '../collections/declaration-info'
import { columnNames } from '../collections/schema'
import { ConfigKeys } from '../config/definitions'
import type { Schemas } from '../api-types'
import type { AuthorizedUser } from '../auth/model'
import type { MongocampContext } from '../context'
import { ColumnSample, exportCursor, exportFileName, exportStream, parseExportFormat } from '../documents/export'
import type { Page } from '../documents/query'
import { projectionFromList, sortFromList } from '../documents/query'
import { draftsOf, withDeletedOf } from '../documents/scope'
import { referencesSecret, secretFieldsOf, withoutSecrets } from '../documents/secrets'
import { overlaps, withoutHidden } from '../documents/field-access'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { paginationHeaders, readCountMode, readPaging } from '../http/paging'
import { asObject, optionalInteger, optionalString } from '../http/validate'
import type { ConvertOptions } from '../lucene'
import { bodyFilter, filterParameter } from '../lucene'
import { booleanQuery, filterOptions, intQuery, pathParam, queryParams, readDocumentBody, readJson, readOptionalJson } from '../http/input'

/** `DocumentRoutes.scala` and `DocumentManyRoutes.scala`: the documents of a collection with the read and write grants. */

/** The most documents an event gives as old values (kept here for the importers of 2.3). */
export { MaxOldValues } from '../documents/service'

/** A page of documents without the secret fields of the collection (`documents/secrets.ts`). */
function pageResponse(page: Page, secrets: readonly string[] = []): Response {
  // 3.0.0: the items are converted by documentToJson
  return convertedJsonResponse(page.items.map(item => withoutSecrets(item, secrets)), { headers: paginationHeaders(page.info) })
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
  return decodeAnyObject(value, `field ${field}`)
}

/** The references to expand (2.4.0): query parameter `expand` (repeated or comma separated) and, for a body, its field `expand`. */
function expandOf(params: URLSearchParams, body?: Record<string, unknown>): string[] {
  const fromQuery = params.getAll('expand').flatMap(value => value.split(','))
  return [...fromQuery, ...(body !== undefined ? stringListField(body, 'expand') : [])].map(value => value.trim()).filter(value => value !== '')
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

/** The filter of the body or the Lucene filter of the query, not both; an empty filter needs `matchAll=true`. */
/** 3.0.0: a Lucene filter in the body of `many/update` and `many/delete` (`{ "$lucene": "status:open" }`), for filters too long for a URL. */
export const LuceneBodyKey = '$lucene'

function manyFilter(params: URLSearchParams, bodyFilterMap: Record<string, unknown>, options: ConvertOptions): Record<string, unknown> {
  const lucene = params.get('filter')
  if (lucene !== null && Object.keys(bodyFilterMap).length > 0) {
    throw MongocampError.badRequest('send the filter in the request body or as query parameter filter, not both', ErrorCodes.ambiguousFilter)
  }
  const bodyLucene = bodyFilterMap[LuceneBodyKey]
  if (bodyLucene !== undefined && (typeof bodyLucene !== 'string' || Object.keys(bodyFilterMap).length > 1)) {
    throw MongocampError.badRequest(`${LuceneBodyKey} must be the only field of the filter, with a Lucene query as text`)
  }
  const filter = convertFields(lucene !== null ? filterParameter(lucene, options) : typeof bodyLucene === 'string' ? filterParameter(bodyLucene, options) : bodyFilterMap)
  // an empty filter matches every document, for an HTTP API that is too easy to do by accident (a filter built from an empty list of ids)
  if (Object.keys(filter).length === 0 && !booleanQuery(params, 'matchAll', false)) {
    throw MongocampError.badRequest(
      'the filter is empty and would match all documents of the collection, send the query parameter matchAll=true if that is intended',
      ErrorCodes.emptyFilter,
    )
  }
  return filter
}

export function registerDocumentRoutes(app: H3, context: MongocampContext): void {
  const { auth, database, config, documents: service } = context
  /** A page of the service as an answer: Extended JSON, without the secrets of the collection, with the paging headers. */
  const pageOf = (collection: string, result: { documents: Document[], info: Page['info'] }, mode: ExtendedJsonMode): Response =>
    pageResponse({ items: result.documents.map(document => documentToJson(document, mode)), info: result.info }, secretFieldsOf(database, collection))

  const base = '/mongodb/collections/:collectionName/documents'
  const collectionParam = (event: H3Event) => pathParam(event, 'collectionName')
  /** The declared refs of the collection: a Lucene term with an id matches their `ObjectId` (2.6.0). */
  const refFields = (collection: string) => context.collections.refFields(context, collection)

  app.get(base, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const request = {
      filter: convertFields(filterParameter(params.get('filter'), filterOptions(params, config, refFields(collection)))),
      sort: sortFromList(params.getAll('sort')),
      projection: projectionFromList(params.getAll('projection')),
    }
    const result = await service.page(user, collection, request, readPaging(params), readCountMode(params), { operation: 'list', expand: expandOf(params), q: params.get('q') ?? undefined, ...withDeletedOf(params, user, collection), ...draftsOf(params) })
    return pageOf(collection, result, extendedJsonMode(params))
  })

  app.get(`${base}/count`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const filter = convertFields(filterParameter(params.get('filter'), filterOptions(params, config, refFields(collection))))
    return jsonResponse({ count: await service.count(user, collection, filter, { q: params.get('q') ?? undefined, ...withDeletedOf(params, user, collection), ...draftsOf(params) }) } satisfies Schemas['CountResponse'])
  })

  app.post(`${base}/count`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const body = asObject(await readJson(event))
    const filter = convertFields(bodyFilter(optionalString(body, 'filter'), filterOptions(params, config, refFields(collection))))
    return jsonResponse({ count: await service.count(user, collection, filter, { q: params.get('q') ?? undefined, ...withDeletedOf(params, user, collection), ...draftsOf(params) }) } satisfies Schemas['CountResponse'])
  })

  app.post(`${base}/search`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const mode = extendedJsonMode(params)
    const body = asObject(await readJson(event))
    const request = {
      filter: convertFields(bodyFilter(optionalString(body, 'filter'), filterOptions(params, config, refFields(collection)))),
      sort: sortFromList(stringListField(body, 'sort')),
      projection: projectionFromList(stringListField(body, 'projection')),
    }
    return pageOf(collection, await service.page(user, collection, request, readPaging(params), readCountMode(params), { operation: 'search', expand: expandOf(params, body), q: params.get('q') ?? undefined, ...withDeletedOf(params, user, collection), ...draftsOf(params) }), mode)
  })

  app.post(base, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const mode = extendedJsonMode(params)
    const body = asObject(await readJson(event))
    const request = {
      filter: convertFields(mapField(body, 'filter', true)),
      sort: mapField(body, 'sort', true),
      projection: mapField(body, 'projection', true),
    }
    if (referencesSecret(request.projection, secretFieldsOf(database, collection))) {
      throw MongocampError.badRequest('the projection must not read the password of the users collection')
    }
    const options = { ...withDeletedOf(params, user, collection), ...draftsOf(params) }
    return pageOf(collection, await service.page(user, collection, request, readPaging(params), readCountMode(params), { operation: 'search', expand: expandOf(params, body), q: params.get('q') ?? undefined, ...options }), mode)
  })

  app.put(base, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    return jsonResponse(await service.insert(user, collection, await readDocumentBody(event)))
  })

  app.get(`${base}/:documentId`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const mode = extendedJsonMode(params)
    // not by the ObjectId only: a document can have any value as id
    const document = await service.get(user, collection, pathParam(event, 'documentId'), { expand: expandOf(params), ...withDeletedOf(params, user, collection), ...draftsOf(params) })
    if (!document) {
      throw MongocampError.notFound('could not find document')
    }
    return jsonResponse(withoutSecrets(documentToJson(document, mode), secretFieldsOf(database, collection)))
  })

  app.delete(`${base}/:documentId`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    return jsonResponse(await service.remove(user, collection, pathParam(event, 'documentId')))
  })

  app.patch(`${base}/:documentId`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const id = pathParam(event, 'documentId')
    return jsonResponse(await service.replace(user, collection, id, await readDocumentBody(event)))
  })

  app.patch(`${base}/:documentId/partial`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const id = pathParam(event, 'documentId')
    return jsonResponse(await service.update(user, collection, id, convertToOperationMap(await readDocumentBody(event))))
  })

  // `DocumentExportRoutes.scala`: a download that is written while the cursor delivers the documents
  /** The export of GET (parameters in the query) and POST (filter, sort, projection and limit in the body, no URL limit). */
  const exportResponse = async (user: AuthorizedUser, collection: string, params: URLSearchParams, request: { filter: Record<string, unknown>, sort: string[], projection: string[], limit: number | undefined, expand: string[] }): Promise<Response> => {
    const format = parseExportFormat(params.get('format'))
    // a csv row has one value per column: a document in a cell is no spreadsheet
    if (format === 'csv' && request.expand.length > 0) {
      throw MongocampError.badRequest('expand is not possible for a csv export, use ndjson or json')
    }
    const refs = service.refs(collection, request.expand)
    // a csv export is for spreadsheets: plain values unless Extended JSON is asked for
    const mode = parseExtendedJsonMode(params.get('extendedJson')) ?? (format === 'csv' ? 'plain' : DefaultExtendedJsonMode)
    if (request.limit !== undefined && request.limit <= 0) {
      throw MongocampError.badRequest('limit has to be greater than 0')
    }
    const scoped = await service.exportFilter(user, collection, convertFields(request.filter), withDeletedOf(params, user, collection), { sort: sortFromList(request.sort), projection: projectionFromList(request.projection) })
    // 2.5.0: EXPORT_MAX_DOCUMENTS caps the export (0: no limit), also one without limit
    const maxDocuments = config.number(ConfigKeys.ExportMaxDocuments)
    const cap = maxDocuments > 0 && (request.limit === undefined || request.limit > maxDocuments) ? maxDocuments : undefined
    const query = {
      filter: scoped.filter,
      sort: sortFromList(request.sort),
      projection: projectionFromList(request.projection),
      // 2.6.0: one more than the cap, so the end marker can tell that the cap cut the export
      limit: cap !== undefined ? cap + 1 : request.limit,
    }
    const target = collectionOf(database, collection)
    const secrets = secretFieldsOf(database, collection)
    let columns: string[] = []
    if (format === 'csv') {
      columns = request.projection.length > 0 ? request.projection : await columnNames(target, ColumnSample, scoped.scope)
      if (request.projection.length === 0 && columns.includes('_id')) {
        columns = ['_id', ...columns.filter(column => column !== '_id')]
      }
      columns = columns.filter(column => !secrets.includes(column) && !scoped.hidden.some(path => overlaps(column, path)))
    }
    const trailer = booleanQuery(params, 'trailer', false)
    const expand = refs.length > 0 ? (documents: Document[]) => service.expand(user, documents, refs) : undefined
    return new Response(exportStream(exportCursor(target, query), format, columns, { mode, secrets, hidden: scoped.hidden, trailer, expand, escapeFormulas: config.boolean(ConfigKeys.ExportCsvEscapeFormulas), cap }), {
      headers: {
        'content-type': 'text/plain; charset=UTF-8',
        'content-disposition': `attachment; filename="${exportFileName(collection, format)}"`,
        // 2.6.0: the cap before the body (a json array has no end marker)
        ...(maxDocuments > 0 ? { 'x-export-max-documents': String(maxDocuments) } : {}),
      },
    })
  }

  app.get(`${base}/export`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const filter = filterParameter(params.get('filter'), filterOptions(params, config, refFields(collection)))
    return exportResponse(user, collection, params, { filter, sort: params.getAll('sort'), projection: params.getAll('projection'), limit: intQuery(params, 'limit'), expand: expandOf(params) })
  })

  app.post(`${base}/export`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const body = asObject(await readJson(event))
    return exportResponse(user, collection, params, {
      filter: bodyFilter(optionalString(body, 'filter'), filterOptions(params, config, refFields(collection))),
      sort: stringListField(body, 'sort'),
      projection: stringListField(body, 'projection'),
      limit: optionalInteger(body, 'limit'),
      expand: expandOf(params, body),
    })
  })

  // `DocumentImportRoutes.scala`: one document per line, read as a stream, limited by IMPORT_MAX_BYTES
  app.post(`${base}/import`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const maxBytes = context.config.number(ConfigKeys.ImportMaxBytes)
    const length = Number(event.req.headers.get('content-length') ?? Number.NaN)
    if (Number.isFinite(length) && length > maxBytes) {
      throw new MongocampError('the body of the request is greater than IMPORT_MAX_BYTES', 413, ErrorCodes.importTooLarge)
    }
    // all or nothing (2.0.0): an aborted import deletes what it stored before; the hooks see the valid documents of each batch
    const state = await service.import(user, collection, event.req.body, maxBytes)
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
    return jsonResponse(await service.insertMany(user, collection, body.map(entry => convertFields(decodeAnyObject(entry))), ordered))
  })

  app.patch(`${base}/many/update`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const body = asObject(await readJson(event))
    const document = mapField(body, 'document', true)
    const params = queryParams(event)
    const filter = manyFilter(params, mapField(body, 'filter'), filterOptions(params, config, refFields(collection)))
    return jsonResponse(await service.updateMany(user, collection, filter, convertToOperationMap(convertFields(document))))
  })

  app.delete(`${base}/many/delete`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const body = await readOptionalJson(event)
    const bodyMap = body === undefined ? {} : decodeAnyObject(body)
    const params = queryParams(event)
    return jsonResponse(await service.removeMany(user, collection, manyFilter(params, bodyMap, filterOptions(params, config, refFields(collection)))))
  })

  // 2.3.0: a soft-deleted document back (collections declared with softDelete)
  app.post(`${base}/:documentId/restore`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    return jsonResponse(await service.restore(user, collection, pathParam(event, 'documentId')))
  })

  // 2.11.0: drafts — publish the working copy, make the document a draft again, or drop the working copy
  for (const [path, action] of [['publish', 'publish'], ['unpublish', 'unpublish'], ['discard-draft', 'discard']] as const) {
    app.post(`${base}/:documentId/${path}`, async (event) => {
      const collection = collectionParam(event)
      const user = await auth.requireCollection(event.req, collection, 'write')
      return jsonResponse(await service.changeDraft(user, collection, pathParam(event, 'documentId'), action))
    })
  }

  // 2.11.0: a document back to its state after (state=before: before) an audit record; needs write and read
  app.post(`${base}/:documentId/history/:auditId/restore`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    const state = queryParams(event).get('state') ?? 'after'
    if (state !== 'after' && state !== 'before') {
      throw MongocampError.decodeFailure('query parameter state', 'after or before')
    }
    return jsonResponse(await service.restoreVersion(user, collection, pathParam(event, 'documentId'), pathParam(event, 'auditId'), state))
  })

  // 2.3.0: what the clients need to know of a declared collection (the typed composable sends versions and leaves out system fields)
  app.get('/mongodb/collections/:collectionName/declaration', async (event) => {
    const collection = collectionParam(event)
    await auth.requireCollection(event.req, collection, 'read')
    const declared = context.collections.resolve(context, collection)
    if (declared === undefined) {
      throw MongocampError.notFound(`the collection ${collection} is not declared`)
    }
    return jsonResponse(declarationInfo(declared, context.collections.referencesTo(context, declared)))
  })

  /** The declaration of an audited collection, 404 with the hint to the flag otherwise. */
  const auditedOf = (collection: string) => {
    const declared = context.collections.resolve(context, collection)
    if (declared?.behaviours.audit === undefined) {
      throw MongocampError.notFound(`the collection ${collection} has no audit (declare it with audit: true)`)
    }
    return declared
  }
  // 3.0.0 (security review H4): the snapshots before / after without the fields the caller may not read (field rules, drafts)
  const auditPage = async (params: URLSearchParams, filter: Document, hidden: readonly string[]): Promise<Response> => {
    const result = await service.auditRecords(filter, readPaging(params), readCountMode(params))
    const visible = (snapshot: unknown) => snapshot !== null && typeof snapshot === 'object' ? withoutHidden(snapshot as Document, hidden) : snapshot
    const items = result.documents.map(record => hidden.length === 0 ? record : { ...record, before: visible(record.before), after: visible(record.after) })
    return pageResponse({ items: items.map(document => documentToJson(document, extendedJsonMode(params))), info: result.info })
  }

  // 2.3.0: the audit records of a document, newest first; for the users who can read the document (administrators also of deleted ones)
  app.get(`${base}/:documentId/history`, async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const declared = auditedOf(collection)
    const params = queryParams(event)
    const idFilter = pathIdFilter(pathParam(event, 'documentId'))
    const readable = await service.get(user, collection, pathParam(event, 'documentId'))
    // 3.1.1: under X-AUTH-ACT-AS the user acted for decides (the rights of the request are the administrator's)
    if (readable === null && !user.acting.canAdministrate(collection)) {
      throw MongocampError.notFound('could not find document')
    }
    const documentId = readable !== null ? readable._id : idFilter._id
    return auditPage(params, { collection: declared.definition.name, database: declared.databaseName, documentId }, await service.hidden(user, collection))
  })

  // 2.3.0: the audit records of a collection, newest first (administrators of the collection); `since` an ISO time, `operation` one kind
  app.get('/mongodb/collections/:collectionName/history', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'administrate')
    // 3.1.1: under X-AUTH-ACT-AS only for a user acted for who administrates the collection
    if (!user.acting.canAdministrate(collection)) {
      throw auth.grantDenied(`the history of ${collection} needs the administrate grant`)
    }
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
    return auditPage(params, filter, await service.hidden(user, collection))
  })
}
