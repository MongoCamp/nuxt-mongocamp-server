import { MongocampError } from '../http/errors'
import type { ConvertOptions } from './converter'
import { luceneQueryToFilter } from './converter'
import { parseLuceneQuery } from './parser'
import type { LuceneQuery } from './query'
import { LuceneQueryError } from './query'

export { luceneQueryToFilter } from './converter'
export type { ConvertOptions } from './converter'
export { discardEscapeChar, ExistsField, parseLuceneQuery } from './parser'
export type { LuceneQuery } from './query'
export { LuceneQueryError } from './query'
export { tokenize } from './tokenizer'
export { convertTermValue, isTimeZone, parseDate } from './values'

/** The default field of the `filter` parameters of the server: terms without a field search the field `""`. */
export const FilterDefaultField = ''

/** Parses and converts a query string (`LuceneQueryConverter.parse` + `toDocument`). */
export function luceneToFilter(input: string, defaultField: string, options: ConvertOptions = {}): Record<string, unknown> {
  return luceneQueryToFilter(parseLuceneQuery(input, defaultField), options)
}

/**
 * The `filter` query parameter of the server (`LuceneQueryTools.parseFilter` + `toFilterMap`): the MongoDB filter of the query, an
 * empty filter without one or for a blank one. A filter that cannot be parsed or converted is a decode failure of the parameter (400, code 4001) with
 * the first line of the reason as additional info. The `_id` and wrapper conversion (`convertFields`) is applied by the routes.
 */
export function filterParameter(input: string | null | undefined, options: ConvertOptions = {}, parameter = 'filter'): Record<string, unknown> {
  // an empty or blank filter is no filter (2.0.0; the driver could not parse it: 400)
  if (input === null || input === undefined || input.trim() === '') {
    return {}
  }
  let query: LuceneQuery
  try {
    query = parseLuceneQuery(input, FilterDefaultField)
    return luceneQueryToFilter(query, options)
  }
  catch (error) {
    const message = error instanceof LuceneQueryError || error instanceof Error ? error.message : ''
    const reason = message.split('\n').map(line => line.trim()).find(line => line !== '') ?? 'the filter syntax is not supported'
    throw MongocampError.decodeFailure(`query parameter ${parameter}`, reason)
  }
}

/**
 * A Lucene filter in a request body (search, copy): blank is no filter, a filter that cannot be parsed is 400 / 4001 "Invalid value for:
 * filter" with the reason, the same answer as for the query parameter.
 */
export function bodyFilter(input: string | null | undefined, options: ConvertOptions = {}): Record<string, unknown> {
  if (input === null || input === undefined || input.trim() === '') {
    return {}
  }
  try {
    return filterParameter(input, options)
  }
  catch (error) {
    throw new MongocampError('Invalid value for: filter', 400, 4001, error instanceof MongocampError ? error.additionalInfo : '')
  }
}
