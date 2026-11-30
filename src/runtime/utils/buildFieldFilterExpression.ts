export type FilterFieldValue = string | number | boolean | Date

/** The characters with a meaning in a Lucene query (and whitespace): escaped with `\\` in a field name. */
const fieldSpecial = /[+\-&|!(){}[\]^"~*?:\\/\s]/g

/**
 * A Lucene filter `field: value` for one field (`findByField`). Texts and dates are a quoted phrase in which `\\` and `"` are escaped; the
 * field name is escaped as a whole (2.5.0: before, a `\\` in the value or a `:` / space in the field could change the query).
 */
export function buildFieldFilterExpression(field: string, value: FilterFieldValue): string {
  const escapedField = field.replace(fieldSpecial, match => `\\${match}`)
  if (typeof value === 'number' || typeof value === 'boolean')
    return `${escapedField}: ${value}`

  const stringValue = value instanceof Date ? value.toISOString() : value
  const escapedValue = stringValue.replace(/[\\"]/g, match => `\\${match}`)
  return `${escapedField}: "${escapedValue}"`
}
