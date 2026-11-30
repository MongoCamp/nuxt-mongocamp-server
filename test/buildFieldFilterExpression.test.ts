import { describe, expect, it } from 'vitest'
import { luceneToFilter } from '../packages/server-core/src/lucene'
import { buildFieldFilterExpression } from '../src/runtime/utils/buildFieldFilterExpression'

describe('buildFieldFilterExpression', () => {
  it('quotes string values', () => {
    expect(buildFieldFilterExpression('name', 'admin')).toBe('name: "admin"')
  })

  it('escapes embedded quotes in string values', () => {
    expect(buildFieldFilterExpression('name', 'a"b')).toBe('name: "a\\"b"')
  })

  it('does not quote number values', () => {
    expect(buildFieldFilterExpression('age', 42)).toBe('age: 42')
  })

  it('does not quote boolean values', () => {
    expect(buildFieldFilterExpression('active', true)).toBe('active: true')
  })

  it('serializes Date values as a quoted ISO string', () => {
    const date = new Date('2026-01-01T00:00:00.000Z')
    expect(buildFieldFilterExpression('createdAt', date)).toBe('createdAt: "2026-01-01T00:00:00.000Z"')
  })

  // 2.5.0: checked against the Lucene parser of the server: the value and the field can never change the structure of the query
  it.each([
    ['name', 'a\\" OR x:"y'],
    ['name', 'back\\slash'],
    ['name', 'q"uote'],
    ['name', 'paren (x) * ? ~ AND OR'],
    ['a b', 'x'],
    ['meta.c:d', 'v'],
    ['f(x)', 'v'],
  ])('field %j with value %j is one exact match', (field, value) => {
    expect(luceneToFilter(buildFieldFilterExpression(field, value), '_id')).toEqual({ [field]: { $eq: value } })
  })

  it('escapes a backslash before a quote, so a value cannot end the phrase', () => {
    expect(buildFieldFilterExpression('name', 'a\\"b')).toBe('name: "a\\\\\\"b"')
  })
})
