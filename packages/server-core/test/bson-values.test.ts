import { Binary, BSONRegExp, Decimal128, Double, Int32, Long, MinKey, ObjectId, Timestamp, UUID } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { instantString, parseIsoInstant } from '../src/bson/iso-instant'
import { decodeAny, parseJson, stringifyJson } from '../src/bson/json'
import { javaDoubleString } from '../src/bson/numbers'
import { convertFields, convertIdValue, convertToOperationMap, pathIdFilter } from '../src/bson/request'
import { idToString, legacyDocument } from '../src/bson/response'
import { MongocampError } from '../src/http/errors'

describe('ISO-8601 instants (IsoInstant.scala)', () => {
  it.each([
    ['2024-06-15T12:00:00Z', '2024-06-15T12:00:00.000Z'],
    ['2024-06-15T12:00:00.123Z', '2024-06-15T12:00:00.123Z'],
    ['2024-06-15T12:00:00.123456789Z', '2024-06-15T12:00:00.123Z'],
    ['2024-06-15T14:00:00+02:00', '2024-06-15T12:00:00.000Z'],
    ['2024-06-15T07:30:00-04:30', '2024-06-15T12:00:00.000Z'],
  ])('reads %s', (input, expected) => {
    expect(parseIsoInstant(input)?.toISOString()).toBe(expected)
  })

  it.each(['2024-06-15', '2024-06-15T12:00:00', '2024-06-15T12:00Z', '2024-02-30T12:00:00Z', '2024-13-01T12:00:00Z', '2024-06-15T24:00:00Z', 'x2024-06-15T12:00:00Z'])('does not read %s', (input) => {
    expect(parseIsoInstant(input)).toBeUndefined()
  })

  it('writes like Instant.toString', () => {
    expect(instantString(new Date('2024-06-15T12:00:00.000Z'))).toBe('2024-06-15T12:00:00Z')
    expect(instantString(new Date('2024-06-15T12:00:00.100Z'))).toBe('2024-06-15T12:00:00.100Z')
  })
})

describe('javaDoubleString', () => {
  it.each([
    [2, '2.0'],
    [1.5, '1.5'],
    [0.001, '0.001'],
    [0.0001, '1.0E-4'],
    [1234567, '1234567.0'],
    [1e7, '1.0E7'],
    [1.5e10, '1.5E10'],
    [-2.5, '-2.5'],
    [0, '0.0'],
    [Number.NaN, 'NaN'],
    [Number.NEGATIVE_INFINITY, '-Infinity'],
  ])('writes %d as %s', (input, expected) => {
    expect(javaDoubleString(input)).toBe(expected)
  })
})

describe('JSON with exact integers', () => {
  it('keeps the digits of large integers', () => {
    const parsed = parseJson('{"big":9007199254740993,"small":5,"fraction":1.5}') as Record<string, unknown>
    expect(parsed.big).toBe(9007199254740993n)
    expect(parsed.small).toBe(5)
    expect(stringifyJson({ big: 9007199254740993n, long: Long.fromString('-9223372036854775808') })).toBe('{"big":9007199254740993,"long":-9223372036854775808}')
  })

  it('decodes like CirceSchema.decodeFromJson: whole numbers are Long, ISO strings are dates', () => {
    const decoded = decodeAny(parseJson('{"a":5,"b":5.0,"c":1.5,"d":9007199254740993,"e":"2024-06-15T12:00:00Z","f":"2024-06-15","g":[1,{"h":null}]}')) as Record<string, unknown>
    expect(decoded.a).toEqual(Long.fromNumber(5))
    expect(decoded.b).toEqual(Long.fromNumber(5))
    expect(decoded.c).toBe(1.5)
    expect(decoded.d).toEqual(Long.fromString('9007199254740993'))
    expect(decoded.e).toEqual(new Date('2024-06-15T12:00:00Z'))
    expect(decoded.f).toBe('2024-06-15')
    expect(decoded.g).toEqual([Long.fromNumber(1), { h: null }])
  })
})

describe('request values (MongoCampBsonConverter)', () => {
  it('converts $date and $numberLong wrappers', () => {
    const converted = convertFields(decodeAny({
      iso: { $date: '2024-06-15T12:00:00Z' },
      epoch: { $date: 1718452800000 },
      epochLong: { $date: { $numberLong: '1718452800000' } },
      long: { $numberLong: '9007199254740993' },
    }) as Record<string, unknown>)
    expect(converted.iso).toEqual(new Date('2024-06-15T12:00:00Z'))
    expect(converted.epoch).toEqual(new Date(1718452800000))
    expect(converted.epochLong).toEqual(new Date(1718452800000))
    expect(converted.long).toEqual(Long.fromString('9007199254740993'))
    expect(() => convertFields({ d: { $date: 'tomorrow' } })).toThrow(/\$date/)
    expect(() => convertFields({ n: { $numberLong: '1.5' } })).toThrow(/\$numberLong/)
  })

  it('converts ids that are ObjectIds, also in the operators of a filter, and leaves the others', () => {
    const hex = '507f1f77bcf86cd799439011'
    expect(convertIdValue(hex)).toEqual(new ObjectId(hex))
    expect(convertIdValue({ $oid: hex })).toEqual(new ObjectId(hex))
    expect(convertIdValue('not-an-id')).toBe('not-an-id')
    expect(convertIdValue({ $in: [hex, 'x'] })).toEqual({ $in: [new ObjectId(hex), 'x'] })
    expect(convertIdValue({ $regex: hex })).toEqual({ $regex: hex })
    expect(convertIdValue({ $numberInt: '5' })).toEqual(new Int32(5))
    // nested documents convert their own _id
    expect(convertFields({ child: { _id: hex } })).toEqual({ child: { _id: new ObjectId(hex) } })
    expect(() => convertIdValue({ $oid: 'xyz' })).toThrow(MongocampError)
  })

  it('searches a path id that looks like a number also as number', () => {
    const hex = '507f1f77bcf86cd799439011'
    expect(pathIdFilter(hex)).toEqual({ _id: new ObjectId(hex) })
    expect(pathIdFilter('abc')).toEqual({ _id: 'abc' })
    expect(pathIdFilter('12345')).toEqual({ _id: { $in: ['12345', Long.fromNumber(12345)] } })
    expect(pathIdFilter('1.5')).toEqual({ _id: { $in: ['1.5', 1.5] } })
  })

  it('builds an update from a plain map: null is $unset, fields are $set, operators stay', () => {
    expect(convertToOperationMap({ a: 'x', b: null, $inc: { c: 1 } })).toEqual({ $set: { a: 'x' }, $unset: { b: '' }, $inc: { c: 1 } })
    expect(convertToOperationMap({ $set: { a: 1 }, b: 2 })).toEqual({ $set: { a: 1, b: 2 } })
  })
})

describe('default response format (BsonConverter.asMap + circe)', () => {
  it('writes ObjectIds as hex, dates as instants and numbers with all digits', () => {
    const document = {
      _id: new ObjectId('507f1f77bcf86cd799439011'),
      ref: { other: new ObjectId('507f1f77bcf86cd799439012') },
      date: new Date('2024-06-15T12:00:00Z'),
      int: new Int32(5),
      plain: 7,
      double: new Double(1.5),
      long: Long.fromString('9007199254740993'),
      decimal: Decimal128.fromString('10.25'),
      regex: new BSONRegExp('^a', 'i'),
      uuid: new UUID('123e4567-e89b-12d3-a456-426614174000'),
      binary: new Binary(Buffer.from([1, 2, 3])),
      min: new MinKey(),
      timestamp: new Timestamp({ t: 1718452800, i: 1 }),
      list: [new ObjectId('507f1f77bcf86cd799439013'), { n: Long.fromNumber(1) }],
      nothing: null,
      nan: Number.NaN,
    }
    expect(stringifyJson(legacyDocument(document))).toBe(
      '{"_id":"507f1f77bcf86cd799439011","ref":{"other":"507f1f77bcf86cd799439012"},"date":"2024-06-15T12:00:00Z","int":5,"plain":7,'
      + '"double":1.5,"long":9007199254740993,"decimal":10.25,"regex":"^a","uuid":"123e4567-e89b-12d3-a456-426614174000","binary":null,'
      + '"min":null,"timestamp":"2024-06-15T12:00:00Z","list":["507f1f77bcf86cd799439013",{"n":1}],"nothing":null,"nan":null}',
    )
  })

  it('writes ids as strings', () => {
    expect(idToString(new ObjectId('507f1f77bcf86cd799439011'))).toBe('507f1f77bcf86cd799439011')
    expect(idToString('abc')).toBe('abc')
    expect(idToString(new Int32(5))).toBe('5')
    expect(idToString(Long.fromString('9007199254740993'))).toBe('9007199254740993')
    expect(idToString(new Double(2))).toBe('2.0')
  })
})
