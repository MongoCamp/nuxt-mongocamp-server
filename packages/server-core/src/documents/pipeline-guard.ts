import type { AuthorizedUser } from '../auth/model'
import { isPlainObject } from '../bson/request'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'

/**
 * Refuses pipelines with operators that are denied (`AGGREGATION_STAGES_DENIED`) and stages that read collections the user may not read
 * (`AggregationPipelineGuard.scala`). The whole value tree is scanned: `$function` and `$accumulator` are expressions inside other stages,
 * `$where` is inside `$match`, and pipelines can be nested in `$lookup`, `$unionWith` and `$facet`. Only for the pipelines of clients.
 */

export interface PipelineStage {
  stage: string
  value: unknown
}

/** The stage name is accepted with and without `$`. */
export function normalizeStage(name: string): string {
  return name.startsWith('$') ? name : `$${name}`
}

function refuseIfDenied(operator: string, denied: Set<string>): void {
  if (denied.has(operator)) {
    throw MongocampError.forbidden(`the operator ${operator} is not allowed in an aggregation`, ErrorCodes.forbiddenStage)
  }
}

function scan(value: unknown, denied: Set<string>): void {
  if (Array.isArray(value)) {
    value.forEach(entry => scan(entry, denied))
  }
  else if (isPlainObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      refuseIfDenied(key, denied)
      scan(entry, denied)
    }
  }
}

/**
 * Refuses a filter, projection or update of a client with a denied operator (`FILTER_OPERATORS_DENIED`, 2.5.0) anywhere in its value
 * tree: `$where` at any level of a filter, `$function` / `$accumulator` inside `$expr` or a projection expression (403, code 4031).
 */
export function checkDeniedFilterOperators(values: readonly unknown[], deniedOperators: readonly string[]): void {
  const denied = new Set(deniedOperators.map(normalizeStage))
  if (denied.size === 0) {
    return
  }
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit)
    }
    else if (isPlainObject(value)) {
      for (const [key, entry] of Object.entries(value)) {
        if (denied.has(key)) {
          throw MongocampError.forbidden(`the operator ${key} is not allowed in a filter`, ErrorCodes.forbiddenStage)
        }
        visit(entry)
      }
    }
  }
  values.forEach(visit)
}

export function checkDeniedOperators(pipeline: PipelineStage[], deniedOperators: string[]): void {
  const denied = new Set(deniedOperators.map(normalizeStage))
  if (denied.size === 0) {
    return
  }
  for (const stage of pipeline) {
    refuseIfDenied(normalizeStage(stage.stage), denied)
    scan(stage.value, denied)
  }
}

type Reference = { name: string } | { unsupported: string }

/** The collections that stages in the value read: a name, or a form that is not supported (a lookup into another database). */
export function referencedCollections(value: unknown): Reference[] {
  const fromValue = (from: unknown): Reference[] => {
    if (typeof from === 'string') {
      return [{ name: from }]
    }
    if (isPlainObject(from)) {
      return [{ unsupported: 'a reference to a collection of another database' }]
    }
    return []
  }
  if (Array.isArray(value)) {
    return value.flatMap(referencedCollections)
  }
  if (!isPlainObject(value)) {
    return []
  }
  return Object.entries(value).flatMap(([key, entry]) => {
    let own: Reference[] = []
    if ((key === '$lookup' || key === '$graphLookup') && isPlainObject(entry)) {
      own = fromValue(entry.from)
    }
    else if (key === '$unionWith' && typeof entry === 'string') {
      own = [{ name: entry }]
    }
    else if (key === '$unionWith' && isPlainObject(entry)) {
      own = fromValue(entry.coll)
    }
    return [...own, ...referencedCollections(entry)]
  })
}

/** The operators and the read grants for every collection that a stage reads, in the database of the collection of the request. */
export function checkPipeline(user: AuthorizedUser, collection: string, pipeline: PipelineStage[], deniedOperators: string[]): void {
  checkDeniedOperators(pipeline, deniedOperators)
  const separator = collection.indexOf(':')
  const prefix = separator >= 0 ? collection.slice(0, separator + 1) : ''
  for (const stage of pipeline) {
    for (const reference of referencedCollections({ [normalizeStage(stage.stage)]: stage.value })) {
      if ('unsupported' in reference) {
        throw MongocampError.forbidden(`${reference.unsupported} is not supported in an aggregation`, ErrorCodes.forbiddenCollectionInStage)
      }
      if (!user.canRead(prefix + reference.name)) {
        throw MongocampError.forbidden(`the user is not allowed to read the collection ${reference.name} in an aggregation`, ErrorCodes.forbiddenCollectionInStage)
      }
    }
  }
}

// stages that have to be the first stage of a pipeline, a $match before them is not possible
const firstStageOnly = new Set(['$geoNear', '$search', '$searchMeta', '$vectorSearch', '$collStats', '$indexStats', '$documents'])

/** The filter of the request as first stage: refused for a pipeline that has to start with a special stage. */
export function checkMatchBefore(pipeline: PipelineStage[]): void {
  const first = pipeline[0]
  if (first && firstStageOnly.has(normalizeStage(first.stage))) {
    const stage = normalizeStage(first.stage)
    throw MongocampError.badRequest(`the filter cannot be combined with a pipeline that starts with ${stage}, put the conditions in the stage itself`, ErrorCodes.filterNotSupported)
  }
}

export function toBsonPipeline(pipeline: PipelineStage[]): Record<string, unknown>[] {
  return pipeline.map(stage => ({ [normalizeStage(stage.stage)]: stage.value }))
}
