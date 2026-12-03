import type { H3 } from 'h3'
import { decodeAny, jsonResponse } from '../bson/json'
import { convertFields, isPlainObject } from '../bson/request'
import { DefaultExtendedJsonMode, documentToJson, parseExtendedJsonMode } from '../bson/response'
import { actingIdentity } from '../auth/model'
import { issuePath } from '../collections/declarations'
import type { MongocampContext } from '../context'
import type { PipelineStage } from '../documents/pipeline-guard'
import { checkPipeline } from '../documents/pipeline-guard'
import { withDeletedOf } from '../documents/scope'
import { MongocampError } from '../http/errors'
import { pathParam, queryParams, readOptionalJson } from '../http/input'
import { paginationHeaders, readCountMode, readPaging } from '../http/paging'

/**
 * `POST /mongodb/collections/{collectionName}/views/{viewName}` (2.10.0): runs a declared view — the parameters of the body (`{ params }`,
 * Extended JSON) are validated by its schema, the pipeline of the server runs after the caller's read scope (the service), with the
 * paging and count of the other reads.
 */
export function registerViewRoutes(app: H3, context: MongocampContext): void {
  const { auth } = context

  app.post('/mongodb/collections/:collectionName/views/:viewName', async (event) => {
    const collection = pathParam(event, 'collectionName')
    const user = await auth.requireCollection(event.req, collection, 'read')
    const name = pathParam(event, 'viewName')
    const view = context.collections.resolve(context, collection)?.views?.find(entry => entry.name === name)
    if (view === undefined) {
      throw MongocampError.notFound(`the collection ${collection} has no view ${name}`)
    }
    const body = await readOptionalJson(event)
    const raw = body === undefined ? undefined : isPlainObject(body) ? body.params : undefined
    if (body !== undefined && !isPlainObject(body)) {
      throw MongocampError.decodeFailure('body', 'an object with params')
    }
    let params: unknown
    if (view.definition.params !== undefined) {
      const result = await view.definition.params['~standard'].validate(raw === undefined ? undefined : convertFields(decodeAny(raw) as Record<string, unknown>))
      if (result.issues !== undefined) {
        throw MongocampError.validation(result.issues.map(issue => ({ path: issuePath(issue.path), message: issue.message })), `the parameters of the view ${name} are not valid`)
      }
      params = result.value
    }
    const stages = await (view.definition.pipeline as (params: unknown, context: { user: unknown, collectionName: string }) => unknown)(params, { user: actingIdentity(user).user, collectionName: collection })
    if (!Array.isArray(stages) || !stages.every(stage => isPlainObject(stage) && Object.keys(stage).length === 1)) {
      throw new Error(`the view ${name} of ${collection} must answer a list of stages with one operator each`)
    }
    // the collections of $lookup / $unionWith need the read grant of the caller, as in an aggregation of a client
    const guarded: PipelineStage[] = stages.map(stage => ({ stage: Object.keys(stage)[0]!.replace(/^\$/, ''), value: Object.values(stage)[0] }) as PipelineStage)
    checkPipeline(user, collection, guarded, [])
    const query = queryParams(event)
    const { documents, info } = await context.documents.aggregate(user, collection, [], stages, false, readPaging(query), readCountMode(query), withDeletedOf(query, user, collection))
    const mode = parseExtendedJsonMode(query.get('extendedJson')) ?? DefaultExtendedJsonMode
    return jsonResponse(documents.map(document => documentToJson(document, mode)), { headers: paginationHeaders(info) })
  })
}
