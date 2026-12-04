import { ObjectId } from 'mongodb'
import type { LuceneQuery } from './query'
import { LuceneQueryError } from './query'
import { convertTermValue } from './values'

/**
 * A Lucene query as MongoDB filter (from `LuceneQueryConverter.scala` of the Scala driver, with Lucene's boolean rules since 2.0.0).
 *
 * - a group matches its required clauses (MUST) and none of its prohibited ones (MUST_NOT); its optional clauses (SHOULD) only count
 *   without a required clause, then one of them has to match, as in Lucene
 * - a group of prohibited clauses only matches every document except them (like Elasticsearch and Solr, Lucene itself matches nothing)
 * - a prohibited group is negated as a whole: `-(a AND b)` is "not both", `$nor` of the group
 * - terms are `$eq` / `$ne` with the converted value (number, boolean, date or text)
 * - wildcards and prefixes are anchored, case-sensitive regular expressions that match line breaks (`$options: "s"`), so an index on the
 *   field serves a prefix (`abc*`); `caseInsensitive` adds the option `i` (the behaviour before 2.0.0, which cannot use index bounds)
 * - ranges are `$gte`/`$gt`/`$lte`/`$lt`, `[* TO *]`, `field:*` and `_exists_:field` are `$exists`
 *
 * With `searchWithValueAndString` a value that converts (e.g. the number `123`) is also searched as the text (`"123"`).
 *
 * 2.6.0: a term with 24 hex characters on a field of `idFields` (the declared refs of the collection) matches the `ObjectId` and the text
 * (`$in` / `$nin`), so `customerId:<hex>` finds the orders of a customer; an array ref matches when one element is the id. Only declared
 * refs: a 24-hex text on any other field stays a plain term (no other filter changes its results).
 */

type Filter = Record<string, unknown>

export interface ConvertOptions {
  searchWithValueAndString?: boolean
  /** Wildcards and prefixes ignore the case (query parameter `filterCaseInsensitive`). */
  caseInsensitive?: boolean
  /** The time zone of dates without offset (`FILTER_TIME_ZONE`), UTC by default. */
  timeZone?: string
  /** Fields whose 24-hex terms also match the `ObjectId` (2.6.0: the declared refs of the collection). */
  idFields?: Iterable<string>
}

interface Settings {
  both: boolean
  caseInsensitive: boolean
  timeZone: string
  idFields: ReadonlySet<string>
}

const ObjectIdHex = /^[0-9a-f]{24}$/i

export function luceneQueryToFilter(query: LuceneQuery, options: ConvertOptions = {}): Filter {
  const settings = { both: options.searchWithValueAndString ?? false, caseInsensitive: options.caseInsensitive ?? false, timeZone: options.timeZone ?? 'UTC', idFields: new Set(options.idFields ?? []) }
  return searchMap(query, false, settings)
}

function searchMap(query: LuceneQuery, negated: boolean, settings: Settings): Filter {
  const result: Filter = {}
  switch (query.type) {
    case 'boolean':
      return negated ? negate(booleanFilter(query, settings)) : booleanFilter(query, settings)
    case 'range':
      appendRange(negated, result, query, settings)
      break
    case 'term':
      appendTerm(negated, result, query.field, query.text, settings, query.quoted === true)
      break
    case 'prefix':
      appendPrefix(negated, result, query.field, query.text, settings.caseInsensitive)
      break
    case 'wildcard':
      appendWildcard(negated, result, query.field, query.text, settings.caseInsensitive)
      break
    case 'matchAll':
      // matches every document, no filter needed; negated it matches none
      return negated ? MatchNothing : result
    case 'exists':
      result[query.field] = { $exists: !negated }
      break
    case 'unsupported':
      throw new LuceneQueryError(`Unsupported lucene query <${query.kind}>: ${query.description}`)
  }
  return result
}

/** A filter that no document matches (every document has an `_id`). */
const MatchNothing: Filter = { _id: { $exists: false } }

/** Not the filter: `$nor` of it; "not any of" for an `$or` keeps its list (`$nor` of the alternatives). */
function negate(filter: Filter): Filter {
  const keys = Object.keys(filter)
  if (keys.length === 0) {
    return MatchNothing
  }
  if (keys.length === 1 && keys[0] === '$or') {
    return { $nor: filter.$or }
  }
  return { $nor: [filter] }
}

/** A group with Lucene's rules (`BooleanQuery` with `Occur`): all MUST, no MUST_NOT, one SHOULD only when there is no MUST. */
function booleanFilter(query: Extract<LuceneQuery, { type: 'boolean' }>, settings: Settings): Filter {
  const must = query.clauses.filter(clause => clause.occur === 'MUST').map(clause => searchMap(clause.query, false, settings))
  const mustNot = query.clauses.filter(clause => clause.occur === 'MUST_NOT').map(clause => searchMap(clause.query, true, settings))
  const should = query.clauses.filter(clause => clause.occur === 'SHOULD').map(clause => searchMap(clause.query, false, settings))
  const parts = [...must, ...mustNot]
  if (must.length === 0 && should.length > 0) {
    // an optional clause without a condition (`{}`, e.g. `*:*`) makes the alternatives match every document
    parts.unshift(should.some(filter => Object.keys(filter).length === 0) ? {} : should.length === 1 ? should[0]! : { $or: should })
  }
  const conditions = parts.filter(filter => Object.keys(filter).length > 0)
  return conditions.length === 0 ? {} : conditions.length === 1 ? conditions[0]! : { $and: conditions }
}

function appendRange(negated: boolean, result: Filter, query: Extract<LuceneQuery, { type: 'range' }>, settings: Settings): void {
  const { field, lower, upper } = query
  const both = settings.both
  const convert = (bound: string) => convertTermValue(bound, settings.timeZone)
  if (lower === null && upper === null) {
    // [* TO *] matches every document with a value
    result[field] = { $exists: !negated }
    return
  }
  // 2.1.0: an inclusive bare date as upper bound covers its whole day (`[* TO 2024-06-15]` includes 12:00 of that day)
  const nextDay = upper !== null && query.includeUpper ? dayAfter(upper) : undefined
  const upperDate = nextDay !== undefined && convert(upper!) instanceof Date ? convert(nextDay) : undefined
  const rangeSearch = (convert: (bound: string) => unknown): Filter => {
    // the upper bound is added first, like in the driver
    const range: Filter = {}
    if (upper !== null) {
      if (upperDate instanceof Date && convert(upper) instanceof Date) {
        range.$lt = upperDate
      }
      else {
        range[query.includeUpper ? '$lte' : '$lt'] = convert(upper)
      }
    }
    if (lower !== null) {
      range[query.includeLower ? '$gte' : '$gt'] = convert(lower)
    }
    return range
  }
  const searchWithStringValue = both && [lower, upper].some(bound => bound !== null && convert(bound) !== bound)
  const inRange = rangeSearch(convert)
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

/** The next day of a bare date (`2024-06-15` → `2024-06-16`), `undefined` for every other text. */
function dayAfter(text: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) {
    return undefined
  }
  const next = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1))
  return next.toISOString().slice(0, 10)
}

function appendTerm(negated: boolean, result: Filter, field: string, termText: string, settings: Settings, quoted = false): void {
  if (containsWildcard(termText)) {
    appendWildcard(negated, result, field, termText, settings.caseInsensitive)
    return
  }
  // 2.1.0: a quoted value that converts (a date, a number, a boolean) also matches the same text, so `note:"2024-06-15T12:00:00Z"`
  // finds a text that looks like a date
  const both = settings.both || quoted
  const text = termText.includes('*') ? unescape(termText) : termText
  if (settings.idFields.has(field) && ObjectIdHex.test(text)) {
    result[field] = { [negated ? '$nin' : '$in']: [new ObjectId(text), text] }
    return
  }
  const value = convertTermValue(text, settings.timeZone)
  const operator = negated ? '$ne' : '$eq'
  if (!both || value === text) {
    result[field] = { [operator]: value }
  }
  else {
    result[negated ? '$and' : '$or'] = [{ [field]: { [operator]: value } }, { [field]: { [operator]: text } }]
  }
}

function appendPrefix(negated: boolean, result: Filter, field: string, prefix: string, caseInsensitive: boolean): void {
  if (prefix === '') {
    result[field] = { $exists: !negated }
    return
  }
  const regex = anchoredRegex(`${literalToRegex(prefix)}(.*?)`, caseInsensitive)
  Object.assign(result, textOrNumberMatch(negated, field, regex, prefix))
  if (!addObjectIdRange(negated, result, field, prefix)) {
    addObjectIdText(negated, result, field, prefix, regex)
  }
}

/**
 * 3.0.0: a hex prefix on `_id` (`_id:6ad7*`) is the range of ObjectIds that start with it (`$gte` the prefix filled with `0`, `$lte` filled
 * with `f`), which the `_id` index serves; text ids still match by the regular expression. Answers false for other fields and prefixes.
 */
function addObjectIdRange(negated: boolean, result: Filter, field: string, prefix: string): boolean {
  if (field !== '_id' || !/^[\da-f]{1,24}$/i.test(prefix)) {
    return false
  }
  const lower = prefix.toLowerCase()
  const range = { $gte: new ObjectId(lower.padEnd(24, '0')), $lte: new ObjectId(lower.padEnd(24, 'f')) }
  const textFilter: Filter = { ...result }
  for (const key of Object.keys(result)) {
    Reflect.deleteProperty(result, key)
  }
  Object.assign(result, negated ? { $and: [textFilter, { _id: { $not: range } }] } : { $or: [textFilter, { _id: range }] })
  return true
}

function appendWildcard(negated: boolean, result: Filter, field: string, text: string, caseInsensitive: boolean): void {
  // field:* matches every document with a value in the field, a regular expression would only match text
  if (text === '*') {
    result[field] = { $exists: !negated }
    return
  }
  const literals = wildcardTokens(text).filter(token => token.literal || (token.char !== '*' && token.char !== '?')).map(token => token.char).join('')
  const regex = anchoredRegex(wildcardToRegex(text), caseInsensitive)
  Object.assign(result, textOrNumberMatch(negated, field, regex, literals))
  addObjectIdText(negated, result, field, literals, regex)
}

/**
 * 2.1.0: a prefix or wildcard on `_id` made of hex characters also matches ObjectIds by their hex text (`_id:6ad7*`). The hex text is
 * lower case, so it is matched without the case. It cannot use an index.
 */
function addObjectIdText(negated: boolean, result: Filter, field: string, literals: string, regex: { $regex: string }): void {
  if (field !== '_id' || !/^[\da-f]+$/i.test(literals)) {
    return
  }
  const objectIdMatch = { $expr: { $and: [{ $eq: [{ $type: '$_id' }, 'objectId'] }, { $regexMatch: { input: { $toString: '$_id' }, regex: regex.$regex, options: 'i' } }] } }
  const textFilter: Filter = { ...result }
  for (const key of Object.keys(result)) {
    Reflect.deleteProperty(result, key)
  }
  // negated: neither the text nor the hex text matches
  Object.assign(result, negated ? { $and: [textFilter, { $nor: [objectIdMatch] }] } : { $or: [textFilter, objectIdMatch] })
}

/** Only characters that the decimal text of a number (`$toString`) can contain, one digit at least: other patterns cannot match one. */
function couldBeNumberText(literals: string): boolean {
  return /^[\d.e+-]*$/i.test(literals) && /\d/.test(literals)
}

/**
 * A regular expression on the text of a field. When the literal characters of the pattern can be part of a number (`1*`, `2?5`, `*.5`),
 * numbers match by their decimal text too (2.0.0: `n:1*` finds 10 and 123). Patterns with other characters stay a plain regular
 * expression, which an index can serve.
 */
function textOrNumberMatch(negated: boolean, field: string, regex: { $regex: string, $options: string }, literals: string): Filter {
  if (!couldBeNumberText(literals)) {
    return { [field]: negated ? { $not: regex } : regex }
  }
  const path = `$${field}`
  const numberMatch = { $expr: { $cond: [{ $isNumber: path }, { $regexMatch: { input: { $toString: path }, regex: regex.$regex, options: regex.$options } }, false] } }
  const either = [{ [field]: regex }, numberMatch]
  return negated ? { $nor: either } : { $or: either }
}

const regexMetaChars = '\\.[]{}()+-|^$/*?'

const AnyTail = '(.*?)'

/**
 * The wildcard value has to match the whole value like in Lucene: anchored at the start, and at the end unless the pattern ends with `*`
 * (a pattern that ends with "anything" needs no end anchor, `^abc` is the cheapest prefix for MongoDB). `.` matches line breaks (`s`); the
 * case only counts without `caseInsensitive` (`i`), which keeps the index bounds of a prefix.
 */
function anchoredRegex(regex: string, caseInsensitive: boolean): { $regex: string, $options: string } {
  const body = regex.endsWith(AnyTail) ? regex.slice(0, -AnyTail.length) : `${regex}$`
  return { $regex: `^${body}`, $options: caseInsensitive ? 'is' : 's' }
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
