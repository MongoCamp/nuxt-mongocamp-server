import { BSON, Long } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { decodeAny, parseJson, stringifyJson } from '../src/bson/json'
import { convertFields } from '../src/bson/request'
import { extendedDocument, parseExtendedJsonMode } from '../src/bson/response'
import { MongocampError } from '../src/http/errors'

// ported from mongocamp-server `converter/ExtendedJsonWriterSuite.scala`

// every type of the database, written as canonical Extended JSON that the driver reads
const original = BSON.EJSON.parse(`{
  "_id": {"$oid": "507f1f77bcf86cd799439011"},
  "int": {"$numberInt": "5"},
  "long": {"$numberLong": "9007199254740993"},
  "double": {"$numberDouble": "2.0"},
  "fraction": {"$numberDouble": "1.5"},
  "decimal": {"$numberDecimal": "10.25"},
  "date": {"$date": {"$numberLong": "1718452800000"}},
  "oid": {"$oid": "507f1f77bcf86cd799439012"},
  "binary": {"$binary": {"base64": "AQID", "subType": "00"}},
  "uuid": {"$binary": {"base64": "Ej5FZ+ibEtOkVkJmFEAAAA==", "subType": "04"}},
  "timestamp": {"$timestamp": {"t": 1700000000, "i": 3}},
  "regex": {"$regularExpression": {"pattern": "^a", "options": "i"}},
  "min": {"$minKey": 1},
  "max": {"$maxKey": 1},
  "text": "2024-06-15T12:00:00Z",
  "flag": true,
  "nothing": null,
  "nested": {"list": [{"$numberInt": "1"}, "a", {"$numberDecimal": "2"}], "child": {"n": {"$numberLong": "7"}}}
}`, { relaxed: false }) as Record<string, unknown>

/** What a client receives: the response as JSON text, parsed with exact integers. */
function received(mode: 'relaxed' | 'canonical'): Record<string, unknown> {
  return parseJson(stringifyJson(extendedDocument(original, mode))) as Record<string, unknown>
}

describe('extended JSON writer', () => {
  it('canonical: every number has a wrapper', () => {
    const map = received('canonical')
    expect(map._id).toEqual({ $oid: '507f1f77bcf86cd799439011' })
    expect(map.int).toEqual({ $numberInt: '5' })
    expect(map.long).toEqual({ $numberLong: '9007199254740993' })
    expect(map.double).toEqual({ $numberDouble: '2.0' })
    expect(map.decimal).toEqual({ $numberDecimal: '10.25' })
    expect(map.date).toEqual({ $date: { $numberLong: '1718452800000' } })
    expect(map.timestamp).toEqual({ $timestamp: { t: 1700000000, i: 3 } })
    expect(map.min).toEqual({ $minKey: 1 })
    // a text that looks like a date is marked, a plain ISO string would be read as a date
    expect(map.text).toEqual({ $string: '2024-06-15T12:00:00Z' })
    expect(map.flag).toBe(true)
    expect(map.nothing).toBeNull()
    expect((map.nested as Record<string, unknown>).list).toEqual([{ $numberInt: '1' }, 'a', { $numberDecimal: '2' }])
  })

  it('relaxed: numbers are numbers, the other types have a wrapper', () => {
    const map = received('relaxed')
    expect(map.int).toBe(5)
    // all 64 bits survive, also in the JSON text
    // beyond 2^53 a JavaScript client would round the number: the wrapper (2.0.0; Java's relaxed writer writes the number)
    expect(map.long).toEqual({ $numberLong: '9007199254740993' })
    expect(stringifyJson(extendedDocument(original, 'relaxed'))).toContain('"long":{"$numberLong":"9007199254740993"}')
    // a Long that JavaScript reads exactly stays a number
    expect(stringifyJson(extendedDocument({ small: Long.fromString('9007199254740991'), negative: Long.fromString('-9007199254740991') }, 'relaxed')))
      .toBe('{"small":9007199254740991,"negative":-9007199254740991}')
    expect(map.fraction).toBe(1.5)
    expect(map.decimal).toEqual({ $numberDecimal: '10.25' })
    expect(map.date).toEqual({ $date: '2024-06-15T12:00:00Z' })
    expect(map._id).toEqual({ $oid: '507f1f77bcf86cd799439011' })
    expect(map.text).toEqual({ $string: '2024-06-15T12:00:00Z' })
    expect((map.nested as Record<string, unknown>).list).toEqual([1, 'a', { $numberDecimal: '2' }])
  })

  it('writes binary data, uuids, regular expressions and timestamps with their wrappers', () => {
    const map = received('relaxed')
    expect(map.binary).toEqual({ $binary: { base64: 'AQID', subType: '00' } })
    expect(map.uuid).toEqual({ $binary: { base64: 'Ej5FZ+ibEtOkVkJmFEAAAA==', subType: '04' } })
    expect(map.regex).toEqual({ $regularExpression: { pattern: '^a', options: 'i' } })
    expect(map.max).toEqual({ $maxKey: 1 })
  })

  it('what is read in canonical mode can be written as it is: the document in the database has the same types', () => {
    const text = stringifyJson(extendedDocument(original, 'canonical'))
    const converted = convertFields(decodeAny(parseJson(text)) as Record<string, unknown>)
    expect(Buffer.from(BSON.serialize(converted)).equals(Buffer.from(BSON.serialize(original)))).toBe(true)
  })

  it('reads the mode of the query parameter', () => {
    expect(parseExtendedJsonMode(undefined)).toBeUndefined()
    expect(parseExtendedJsonMode('')).toBeUndefined()
    expect(parseExtendedJsonMode('relaxed')).toBe('relaxed')
    expect(parseExtendedJsonMode(' Canonical ')).toBe('canonical')
    try {
      parseExtendedJsonMode('legacy')
      expect.unreachable()
    }
    catch (error) {
      expect(error).toBeInstanceOf(MongocampError)
      expect((error as MongocampError).status).toBe(400)
      expect((error as MongocampError).message).toContain('relaxed or canonical')
    }
  })

  it('keeps a text with the wrapper $string a text, in the decoder of the requests and in the converter', () => {
    const decoded = decodeAny({ a: { $string: '2024-06-15T12:00:00Z' }, b: '2024-06-15T12:00:00Z' }) as Record<string, unknown>
    expect(decoded.a).toEqual({ $string: '2024-06-15T12:00:00Z' })
    expect(decoded.b).toBeInstanceOf(Date)
    const converted = convertFields(decoded)
    expect(converted.a).toBe('2024-06-15T12:00:00Z')
    expect(converted.b).toBeInstanceOf(Date)
    const nested = convertFields({ c: [{ $string: 'x' }, { d: { $string: 'y' } }] })
    expect(nested.c).toEqual(['x', { d: 'y' }])
    expect(() => convertFields(decodeAny({ c: { $string: 5 } }) as Record<string, unknown>)).toThrow(MongocampError)
  })
})
