import type { H3, H3Event } from 'h3'
import type { Document } from 'mongodb'
import { decodeAny, jsonResponse } from '../bson/json'
import { convertFields } from '../bson/request'
import { DefaultExtendedJsonMode, documentToJson, legacyValue, parseExtendedJsonMode } from '../bson/response'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import type { PipelineStage } from '../documents/pipeline-guard'
import { checkMatchBefore, checkPipeline, toBsonPipeline } from '../documents/pipeline-guard'
import { withDeletedOf } from '../documents/scope'
import { secretFieldsOf, withoutSecrets } from '../documents/secrets'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { paginationHeaders, readCountMode, readPaging } from '../http/paging'
import { asObject, optionalBoolean, optionalString } from '../http/validate'
import { bodyFilter, filterParameter } from '../lucene'
import { filterOptions, pathParam, queryParams, readJson } from '../http/input'

/** `MongoAggregateRequest`: the stages with any JSON value (decoded like a document: ISO instants are dates, whole numbers 64 bit). */
function readAggregateRequest(body: unknown): { pipeline: PipelineStage[], allowDiskUse: boolean, filter: string | undefined } {
  const object = asObject(body)
  if (!Array.isArray(object.pipeline)) {
    throw MongocampError.decodeFailure('body', 'field pipeline')
  }
  const pipeline = object.pipeline.map((entry, index) => {
    const stage = asObject(entry, `pipeline[${index}]`)
    if (typeof stage.stage !== 'string') {
      throw MongocampError.decodeFailure('body', `field pipeline[${index}].stage`)
    }
    return { stage: stage.stage, value: decodeAny(stage.value) }
  })
  return { pipeline, allowDiskUse: optionalBoolean(object, 'allowDiskUse') ?? false, filter: optionalString(object, 'filter') }
}

/** `CollectionRoutes.aggregate` and `distinct`: aggregations of the clients behind the pipeline guard. */
export function registerAggregationRoutes(app: H3, context: MongocampContext): void {
  const { auth, database, config } = context
  const collectionParam = (event: H3Event) => pathParam(event, 'collectionName')

  app.post('/mongodb/collections/:collectionName/aggregate', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const params = queryParams(event)
    const mode = parseExtendedJsonMode(params.get('extendedJson')) ?? DefaultExtendedJsonMode
    const paging = readPaging(params)
    const count = readCountMode(params)
    const request = readAggregateRequest(await readJson(event))
    const queryFilter = params.get('filter')
    // 2.1.0: the filter also in the body (no URL limit); one of both, a filter that is silently ignored would aggregate other documents
    if (queryFilter !== null && queryFilter.trim() !== '' && request.filter !== undefined && request.filter.trim() !== '') {
      throw MongocampError.badRequest('send the filter in the query or in the body, not in both', ErrorCodes.ambiguousFilter)
    }
    const matchFilter = request.filter !== undefined
      ? bodyFilter(request.filter, filterOptions(params, config, context.collections.refFields(context, collection)))
      : filterParameter(queryFilter, filterOptions(params, config, context.collections.refFields(context, collection)))
    checkPipeline(user, collection, request.pipeline, config.list(ConfigKeys.AggregationStagesDenied))
    const prefix: Document[] = []
    if (Object.keys(matchFilter).length > 0) {
      // the filter of the list as first stage: the aggregation works on the documents that the filter matches
      checkMatchBefore(request.pipeline)
      prefix.push({ $match: convertFields(matchFilter) })
    }
    const secrets = secretFieldsOf(database, collection)
    if (secrets.length > 0) {
      // the users collection: no stage can read the password hash
      prefix.unshift({ $unset: [...secrets] })
    }
    // the scope of the caller comes first, before every stage of the client (service)
    const { documents, info } = await context.documents.aggregate(user, collection, prefix, toBsonPipeline(request.pipeline), request.allowDiskUse, paging, count, withDeletedOf(params, user, collection))
    return jsonResponse(documents.map(document => withoutSecrets(documentToJson(document, mode), secrets)), { headers: paginationHeaders(info) })
  })

  app.post('/mongodb/collections/:collectionName/distinct/:field', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    const fieldName = pathParam(event, 'field')
    if (secretFieldsOf(database, collection).some(secret => fieldName === secret || fieldName.startsWith(`${secret}.`))) {
      throw MongocampError.badRequest(`the field ${fieldName} of the users collection cannot be read`)
    }
    const params = queryParams(event)
    const { documents, info } = await context.documents.distinct(user, collection, fieldName, readPaging(params), readCountMode(params), withDeletedOf(params, user, collection))
    // plain by default (1.x and 2.0); relaxed / canonical keep the types (2.1.0)
    const mode = parseExtendedJsonMode(params.get('extendedJson'))
    return jsonResponse(documents.map(document => mode === undefined || mode === 'plain' ? legacyValue(document.field) : documentToJson({ v: document.field }, mode).v), { headers: paginationHeaders(info) })
  })
}
