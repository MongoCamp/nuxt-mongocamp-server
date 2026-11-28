import type { Binary, Decimal128 } from 'mongodb'
import { BSONRegExp, Double, Int32, Long, MaxKey, MinKey, ObjectId, Timestamp } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { decodeAny } from '../src/bson/json'
import { convertFields, convertWrapper } from '../src/bson/request'
import { MongocampError } from '../src/http/errors'

// ported from mongocamp-server `converter/ExtendedJsonConverterSuite.scala`; values go through `decodeAny` like a request body

function convert(key: string, value: unknown): unknown {
  const result = convertWrapper(decodeAny({ [key]: value }) as Record<string, unknown>)
  if (result === undefined) {
    throw new Error(`${key} is not a wrapper`)
  }
  return result
}

function refused(key: string, value: unknown): void {
  try {
    convert(key, value)
    expect.unreachable(`${key} with ${JSON.stringify(value)} was accepted`)
  }
  catch (error) {
    expect(error).toBeInstanceOf(MongocampError)
    expect((error as MongocampError).status).toBe(400)
    expect((error as MongocampError).message).toContain(key)
  }
}

describe('extended JSON wrappers in requests', () => {
  it('converts numbers', () => {
    expect(convert('$numberInt', '123')).toEqual(new Int32(123))
    expect(convert('$numberInt', '-2147483648')).toEqual(new Int32(-2147483648))
    expect(convert('$numberInt', 7)).toEqual(new Int32(7))
    expect(convert('$numberDouble', '1.5')).toEqual(new Double(1.5))
    expect(convert('$numberDouble', 'Infinity')).toEqual(new Double(Number.POSITIVE_INFINITY))
    expect(convert('$numberDouble', '-Infinity')).toEqual(new Double(Number.NEGATIVE_INFINITY))
    expect(Number.isNaN((convert('$numberDouble', 'NaN') as Double).valueOf())).toBe(true)
    expect((convert('$numberDecimal', '1.10') as Decimal128).toString()).toBe('1.10')
  })

  it('converts the id and the binary types', () => {
    expect(convert('$oid', '507f1f77bcf86cd799439011')).toEqual(new ObjectId('507f1f77bcf86cd799439011'))
    const binary = convert('$binary', { base64: 'AQID', subType: '00' }) as Binary
    expect(binary.sub_type).toBe(0)
    expect([...binary.buffer]).toEqual([1, 2, 3])
    expect((convert('$binary', { base64: 'AQID', subType: '80' }) as Binary).sub_type).toBe(0x80)
    const uuid = convert('$uuid', '123e4567-e89b-12d3-a456-426614174000') as Binary
    expect(uuid.sub_type).toBe(4)
    expect(Buffer.from(uuid.buffer).toString('hex')).toBe('123e4567e89b12d3a456426614174000')
  })

  it('converts timestamp, regular expression and the keys', () => {
    expect(convert('$timestamp', { t: 1700000000, i: 5 })).toEqual(new Timestamp({ t: 1700000000, i: 5 }))
    expect(convert('$regularExpression', { pattern: '^a.*', options: 'i' })).toEqual(new BSONRegExp('^a.*', 'i'))
    expect(convert('$regularExpression', { pattern: 'x' })).toEqual(new BSONRegExp('x', ''))
    expect(convert('$minKey', 1)).toBeInstanceOf(MinKey)
    expect(convert('$maxKey', 1)).toBeInstanceOf(MaxKey)
  })

  it('refuses content that is not valid as bad request, with the key in the message', () => {
    refused('$numberInt', '12.5')
    refused('$numberInt', '3000000000')
    refused('$numberInt', { a: 1 })
    refused('$numberDouble', 'one')
    refused('$numberDecimal', 'abc')
    refused('$oid', 'xyz')
    refused('$oid', 5)
    refused('$binary', 'AQID')
    refused('$binary', { base64: '***', subType: '00' })
    refused('$binary', { base64: 'AQID', subType: 'zz' })
    refused('$binary', { base64: 'AQID' })
    refused('$timestamp', { t: 1 })
    refused('$timestamp', { t: -1, i: 1 })
    refused('$timestamp', { t: 1, i: 1, x: 1 })
    refused('$regularExpression', { pattern: 'x', options: 'q' })
    refused('$regularExpression', 'x')
    refused('$uuid', 'not-a-uuid')
    refused('$minKey', 2)
    refused('$maxKey', 'max')
  })

  it('treats only a map with exactly one wrapper key as wrapper', () => {
    expect(convertWrapper({ a: 1 })).toBeUndefined()
    expect(convertWrapper({ $numberInt: '1', other: 2 })).toBeUndefined()
    expect(convertWrapper({ $gt: 1 })).toBeUndefined()
    expect(convertWrapper({})).toBeUndefined()
  })

  it('converts wrappers in documents and filters: nested, in lists and in the id', () => {
    const converted = convertFields(decodeAny({
      _id: { $numberInt: '7' },
      n: { $numberInt: '5' },
      nested: { deep: { $numberDecimal: '2.50' }, list: [{ $numberInt: '1' }, 2, { $oid: '507f1f77bcf86cd799439011' }] },
      filter: { $in: [{ $numberInt: '1' }, { $numberInt: '2' }] },
      plain: { a: 1, $numberInt: '9' },
    }) as Record<string, unknown>)
    expect(converted._id).toEqual(new Int32(7))
    expect(converted.n).toEqual(new Int32(5))
    const nested = converted.nested as Record<string, unknown>
    expect((nested.deep as Decimal128).toString()).toBe('2.50')
    // a plain whole number of a request is a 64 bit integer, as in the Scala server
    expect(nested.list).toEqual([new Int32(1), Long.fromNumber(2), new ObjectId('507f1f77bcf86cd799439011')])
    expect((converted.filter as Record<string, unknown>).$in).toEqual([new Int32(1), new Int32(2)])
    // two keys: a document
    expect(converted.plain).toEqual({ a: Long.fromNumber(1), $numberInt: '9' })
  })
})
