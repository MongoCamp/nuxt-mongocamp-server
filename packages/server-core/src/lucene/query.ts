/**
 * The queries that the Lucene parser produces (the subset of `org.apache.lucene.search.Query` that `LuceneQueryConverter` knows),
 * plus the kinds it does not support, which fail in the converter like in the Scala driver.
 */

export type Occur = 'MUST' | 'SHOULD' | 'MUST_NOT'

export interface BooleanClause {
  occur: Occur
  query: LuceneQuery
}

export type LuceneQuery
  = | { type: 'boolean', clauses: BooleanClause[] }
    | { type: 'term', field: string, text: string, quoted?: boolean }
    | { type: 'range', field: string, lower: string | null, upper: string | null, includeLower: boolean, includeUpper: boolean }
    | { type: 'prefix', field: string, text: string }
    | { type: 'wildcard', field: string, text: string }
    | { type: 'matchAll' }
    | { type: 'exists', field: string }
    | { type: 'unsupported', kind: 'FuzzyQuery' | 'BoostQuery' | 'RegexpQuery', description: string }

/** A query string that cannot be parsed (`ParseException`) or a query the converter cannot handle (`IllegalArgumentException`). */
export class LuceneQueryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LuceneQueryError'
  }
}

/** Text form of a query for messages, close to Lucene's `Query.toString`. */
export function describeQuery(query: LuceneQuery): string {
  switch (query.type) {
    case 'boolean':
      return query.clauses.map(clause => `${clause.occur === 'MUST' ? '+' : clause.occur === 'MUST_NOT' ? '-' : ''}${
        clause.query.type === 'boolean' ? `(${describeQuery(clause.query)})` : describeQuery(clause.query)}`).join(' ')
    case 'term':
      return `${query.field}:${query.text}`
    case 'range':
      return `${query.field}:${query.includeLower ? '[' : '{'}${query.lower ?? '*'} TO ${query.upper ?? '*'}${query.includeUpper ? ']' : '}'}`
    case 'prefix':
      return `${query.field}:${query.text}*`
    case 'wildcard':
      return `${query.field}:${query.text}`
    case 'matchAll':
      return '*:*'
    case 'exists':
      return `FieldExistsQuery [field=${query.field}]`
    case 'unsupported':
      return query.description
  }
}
