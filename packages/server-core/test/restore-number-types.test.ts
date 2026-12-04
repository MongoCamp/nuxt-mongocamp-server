import { Double, Int32, Long } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { restoreNumberTypes } from '../src/collections/declarations'

// 3.0.0 (plan 12 phase 18): the BSON number types of the input survive the schema, unless the schema changed the value

describe('restoreNumberTypes', () => {
  it('puts back Long, Int32 and Double where the schema answers the same number', () => {
    const input = { a: Long.fromNumber(5), b: new Int32(3), c: new Double(2.5), list: [Long.fromNumber(1), 2], nested: { n: Long.fromNumber(7) } }
    const output = { a: 5, b: 3, c: 2.5, list: [1, 2], nested: { n: 7 }, added: 1 }
    expect(restoreNumberTypes(input, output)).toEqual({ a: input.a, b: input.b, c: input.c, list: [input.list[0], 2], nested: { n: input.nested.n }, added: 1 })
  })

  it('keeps what the schema changed', () => {
    expect(restoreNumberTypes({ qty: Long.fromNumber(5) }, { qty: 10 })).toEqual({ qty: 10 })
    expect(restoreNumberTypes({ qty: Long.fromNumber(5) }, { qty: '5' })).toEqual({ qty: '5' })
  })
})
