import type { LuceneQuery } from './query'
import { LuceneQueryError } from './query'
import { convertTermValue } from './values'

/**
 * A Lucene query as MongoDB filter, ported from `LuceneQueryConverter.scala` of the Scala driver with its results (also where they
 * are surprising, e.g. a negated AND group becomes `$nor` of the terms; the server pins these results in its tests).
 *
 * - terms are `$eq` / `$ne` with the converted value (number, boolean, date or text)
 * - wildcards and prefixes are anchored, case-insensitive regular expressions that match line breaks (`$options: "is"`)
 * - ranges are `$gte`/`$gt`/`$lte`/`$lt`, `[* TO *]`, `field:*` and `_exists_:field` are `$exists`
 *
 * With `searchWithValueAndString` a value that converts (e.g. the number `123`) is also searched as the text (`"123"`).
 */

type Filter = Record<string, unknown>

export interface ConvertOptions {
  searchWithValueAndString?: boolean
}

export function luceneQueryToFilter(query: LuceneQuery, options: ConvertOptions = {}): Filter {
  return searchMap(query, false, options.searchWithValueAndString ?? false)
}

function searchMap(query: LuceneQuery, negated: boolean, both: boolean): Filter {
  const result: Filter = {}
  switch (query.type) {
    case 'boolean':
      appendBoolean(result, query, both, negated)
      break
    case 'range':
      appendRange(negated, result, query, both)
      break
    case 'term':
      appendTerm(negated, result, query.field, query.text, both)
      break
    case 'prefix':
      appendPrefix(negated, result, query.field, query.text)
      break
    case 'wildcard':
      appendWildcard(negated, result, query.field, query.text)
      break
    case 'matchAll':
      // matches every document, no filter needed
      break
    case 'exists':
      result[query.field] = { $exists: !negated }
      break
    case 'unsupported':
      throw new LuceneQueryError(`Unsupported lucene query <${query.kind}>: ${query.description}`)
  }
  return result
}

function appendBoolean(result: Filter, query: Extract<LuceneQuery, { type: 'boolean' }>, both: boolean, negate: boolean): void {
  const listOfAnd: Filter[] = []
  const listOfOr: Filter[] = []
  let nextTypeAnd = true
  for (const clause of query.clauses) {
    const queryMap = searchMap(clause.query, clause.occur === 'MUST_NOT', both)
    // MUST and MUST_NOT are "and", SHOULD is "or"; a clause after an "or" clause goes to the "or" list
    const thisTypeAnd = clause.occur !== 'SHOULD'
    if (nextTypeAnd && thisTypeAnd) {
      listOfAnd.push(queryMap)
    }
    else {
      listOfOr.push(queryMap)
    }
    nextTypeAnd = thisTypeAnd
  }
  if (listOfAnd.length > 0) {
    result[negate ? '$nor' : '$and'] = listOfAnd
  }
  if (listOfOr.length > 0) {
    result[negate ? '$nor' : '$or'] = listOfOr
  }
}

function appendRange(negated: boolean, result: Filter, query: Extract<LuceneQuery, { type: 'range' }>, both: boolean): void {
  const { field, lower, upper } = query
  if (lower === null && upper === null) {
    // [* TO *] matches every document with a value
    result[field] = { $exists: !negated }
    return
  }
  const rangeSearch = (convert: (bound: string) => unknown): Filter => {
    // the upper bound is added first, like in the driver
    const range: Filter = {}
    if (upper !== null) {
      range[query.includeUpper ? '$lte' : '$lt'] = convert(upper)
    }
    if (lower !== null) {
      range[query.includeLower ? '$gte' : '$gt'] = convert(lower)
    }
    return range
  }
  const searchWithStringValue = both && [lower, upper].some(bound => bound !== null && convertTermValue(bound) !== bound)
  const inRange = rangeSearch(convertTermValue)
  const inStringRange = rangeSearch(bound => bound)
  if (negated) {
    if (searchWithStringValue) {
      result.$and = [{ [field]: { $not: inRange } }, { [field]: { $not: inStringRange } }]
    }
    else {
      result[field] = { $not: inRange }
    }
  }
  else if (searchWithStringValue) {
    result.$or = [{ [field]: inRange }, { [field]: inStringRange }]
  }
  else {
    result[field] = inRange
  }
}

function appendTerm(negated: boolean, result: Filter, field: string, termText: string, both: boolean): void {
  if (containsWildcard(termText)) {
    appendWildcard(negated, result, field, termText)
    return
  }
  const text = termText.includes('*') ? unescape(termText) : termText
  const value = convertTermValue(text)
  const operator = negated ? '$ne' : '$eq'
  if (!both || value === text) {
    result[field] = { [operator]: value }
  }
  else {
    result[negated ? '$and' : '$or'] = [{ [field]: { [operator]: value } }, { [field]: { [operator]: text } }]
  }
}

function appendPrefix(negated: boolean, result: Filter, field: string, prefix: string): void {
  if (prefix === '') {
    result[field] = { $exists: !negated }
    return
  }
  const searches = [{ [field]: anchoredRegex(`${literalToRegex(prefix)}(.*?)`) }]
  result[negated ? '$nor' : '$and'] = searches
}

function appendWildcard(negated: boolean, result: Filter, field: string, text: string): void {
  // field:* matches every document with a value in the field, a regular expression would only match text
  if (text === '*') {
    result[field] = { $exists: !negated }
    return
  }
  const regex = anchoredRegex(wildcardToRegex(text))
  result[field] = negated ? { $not: regex } : regex
}

const regexMetaChars = '\\.[]{}()+-|^$/*?'

// the wildcard value has to match the whole value like in Lucene, the search is case-insensitive and . matches line breaks
function anchoredRegex(regex: string): { $regex: string, $options: string } {
  return { $regex: `^${regex}$`, $options: 'is' }
}

function literalCharToRegex(char: string): string {
  return regexMetaChars.includes(char) ? `\\${char}` : char
}

function literalToRegex(value: string): string {
  return [...value].map(literalCharToRegex).join('')
}

/** The characters of a wildcard value: wildcards (`*`, `?`) unescaped, everything after `\` literal. */
function wildcardTokens(value: string): Array<{ literal: boolean, char: string }> {
  const tokens: Array<{ literal: boolean, char: string }> = []
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!
    if (char === '\\' && index + 1 < value.length) {
      index += 1
      tokens.push({ literal: true, char: value[index]! })
    }
    else {
      tokens.push({ literal: char === '\\', char })
    }
  }
  return tokens
}

function containsWildcard(value: string): boolean {
  return wildcardTokens(value).some(token => !token.literal && token.char === '*')
}

function unescape(value: string): string {
  return wildcardTokens(value).map(token => token.char).join('')
}

function wildcardToRegex(value: string): string {
  return wildcardTokens(value).map((token) => {
    if (!token.literal && token.char === '*') {
      return '(.*?)'
    }
    if (!token.literal && token.char === '?') {
      return '.'
    }
    return literalCharToRegex(token.char)
  }).join('')
}
